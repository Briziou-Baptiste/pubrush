import os
import secrets
import logging
from datetime import datetime, timedelta, timezone
from dotenv import load_dotenv

# Load environment variables
if os.getenv("PYTHON_DOTENV_DISABLED") != "1":
    if os.getenv("APP_ENV") == "staging" and os.path.exists(".env.staging"):
        load_dotenv(".env.staging")
    else:
        load_dotenv()

from fastapi import Depends, FastAPI, HTTPException, Request, Response, status
from fastapi.middleware.cors import CORSMiddleware
from starlette.formparsers import MultiPartParser, MultiPartException
from sqlalchemy import delete, select, func, or_
from sqlalchemy.orm import Session, selectinload
from sqlalchemy.exc import IntegrityError
from starlette.concurrency import run_in_threadpool

# P1-A: Borne de spool mémoire portée à 3 MiB pour éviter tout débordement disque (/tmp)
# avant application stricte du plafond de requête de 2.06 MiB (2 MiB payload + délimiteurs)
MultiPartParser.spool_max_size = 3 * 1024 * 1024

from app.core.logging_filter import SensitiveDataFilter, setup_logging_filters

# Configure sensitive data filter on root and uvicorn loggers
setup_logging_filters()

from app.api.routes.admissions import router as admissions_router
from app.api.routes.barathons import router as barathons_router
from app.api.routes.ws import router as ws_router
from app.api.routes.web_auth import router as web_auth_router
from app.api.routes.expenses import router as expenses_router
from app.api.routes.bars import router as bars_router
from app.api.routes.saved_barathons import router as saved_barathons_router
from app.api.routes.partner_events import router as partner_events_router
from app.api.routes.photo_mystery import router as photo_mystery_router
from app.core.lifespan import lifespan
from app.core.rate_limiter import InMemoryRateLimiter
from app.api.deps.auth import auth_limiter, get_account_management_user, get_current_user
from app.api.deps.barathons import get_barathon_with_access
from app.db import get_db
from app.models import BetaInvitation, Role, User, PasswordResetToken, BarathonParticipantRole, Barathon, BarathonJoinRequest, BarathonParticipant, BarathonStop, PartnerEvent, MapFilter, EventTicket, PartnerEventUser, PartnerEventSpot, AppUsageLog
from app.schemas import AdminUserRead, BetaInvitationCreate, BetaInvitationRead, BetaInvitationIssued, MeResponse, RoleRead, TokenResponse, UserCreate, UserLogin, UserRead, UserPublicRead, PasswordResetRequest, PasswordResetConfirm, PasswordChangeRequest, UserUpdatePayload, UserStatsResponse, PartnerEventRead, MapFilterRead, PartnerEventSpotRead, PartnerEventSpotCreate
from app.security import create_access_token, decode_access_token, hash_password, verify_password
from app.services import admission_service as admissions, beta_access, web_auth
from app.services.email_service import send_reset_code_email
from app.services.websocket_service import websocket_service
from app.websocket.registry import ws_manager

app = FastAPI(
    title="Pubrush API",
    version="0.1.0",
    lifespan=lifespan,
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)

# Rate limiters
forgot_limiter = InMemoryRateLimiter(requests_limit=5, window_seconds=60)


@app.middleware("http")
async def security_headers_middleware(request: Request, call_next):
    # P1-A: Rejet immédiat en amont des requêtes d'upload photo volumineuses ou non authentifiées avant parsing multipart
    upload_stream_exceeded = False
    if request.method == "POST" and request.url.path.endswith("/photo-mystery/upload"):
        auth_hdr = request.headers.get("authorization", "")
        if not auth_hdr.startswith("Bearer "):
            return Response(
                content='{"detail":"Token manquant ou format invalide."}',
                status_code=401,
                media_type="application/json",
            )
        token = auth_hdr.split("Bearer ", 1)[1].strip()
        payload = decode_access_token(token)
        if not payload or payload.get("scope") != "photo_upload":
            return Response(
                content='{"detail":"Jeton de capacité d\'upload invalide ou expiré."}',
                status_code=401,
                media_type="application/json",
            )
        if not payload.get("challenge_id") or not payload.get("jti"):
            return Response(
                content='{"detail":"Token d\'upload incomplet."}',
                status_code=401,
                media_type="application/json",
            )

        max_bytes = 2 * 1024 * 1024 + 65536  # 2.06 MiB (2 MiB payload + délimiteurs multipart)
        content_length = request.headers.get("content-length")
        if content_length:
            try:
                if int(content_length) > max_bytes:
                    return Response(
                        content='{"detail":"Fichier trop volumineux (maximum 2 MiB)."}',
                        status_code=413,
                        media_type="application/json",
                    )
            except ValueError:
                return Response(
                    content='{"detail":"Header Content-Length invalide."}',
                    status_code=400,
                    media_type="application/json",
                )

        # Borne systématique du flux ASGI (avec ou sans Content-Length, couvrant flux chunked et Content-Length mensonger) :
        # coupe Starlette dès 2.06 MiB pour empêcher tout débordement mémoire ou disque (/tmp)
        bytes_received = 0
        raw_receive = request._receive

        async def bounded_receive():
            nonlocal bytes_received, upload_stream_exceeded
            msg = await raw_receive()
            if msg.get("type") == "http.request":
                bytes_received += len(msg.get("body", b""))
                if bytes_received > max_bytes:
                    upload_stream_exceeded = True
                    raise MultiPartException("Fichier trop volumineux (maximum 2 MiB).")
            return msg

        request._receive = bounded_receive

    try:
        response: Response = await call_next(request)
    except MultiPartException:
        response = Response(
            content='{"detail":"Fichier trop volumineux (maximum 2 MiB)."}',
            status_code=413,
            media_type="application/json",
        )
    if upload_stream_exceeded:
        response = Response(
            content='{"detail":"Fichier trop volumineux (maximum 2 MiB)."}',
            status_code=413,
            media_type="application/json",
        )
    if (
        web_auth.COOKIE_NAME in request.cookies
        or request.url.path.startswith("/auth/")
        or request.url.path.startswith("/admin/")
        or request.url.path == "/register"
        or request.url.path.endswith("/web-session")
    ):
        response.headers.update(admissions.NO_STORE)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["X-XSS-Protection"] = "1; mode=block"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


allowed_origins_env = os.getenv("ALLOWED_ORIGINS", "")
if allowed_origins_env:
    allowed_origins = [o.strip() for o in allowed_origins_env.split(",") if o.strip()]
else:
    allowed_origins = [
        "https://pubrush.com",
        "https://admin.pubrush.com",
        "https://api.pubrush.com",
        "http://localhost:3000",
        "http://localhost:8081",
        "http://localhost:19006",
    ]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Error-Code", "Retry-After"],
)

app.state.allowed_origins = frozenset(allowed_origins)
app.state.web_origin = os.getenv("WEB_AUTH_ORIGIN", "https://pubrush.com")
app.state.native_ws_origin = os.getenv("NATIVE_WS_ORIGIN", "https://api.pubrush.com")
if app.state.native_ws_origin == app.state.web_origin:
    raise RuntimeError("WEB_AUTH_ORIGIN and NATIVE_WS_ORIGIN must be distinct")
app.include_router(web_auth_router)
app.include_router(admissions_router)
app.include_router(barathons_router)
app.include_router(ws_router)
app.include_router(expenses_router)
app.include_router(bars_router)
app.include_router(saved_barathons_router)
app.include_router(partner_events_router)
app.include_router(photo_mystery_router)

@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/register")
def registration_policy():
    return {"beta_invite_only": beta_access.invite_only()}


@app.post("/register", response_model=UserRead, status_code=status.HTTP_201_CREATED, dependencies=[Depends(auth_limiter)])
def register(payload: UserCreate, db: Session = Depends(get_db)):
    invitation = beta_access.find_invitation(db, payload.beta_invite_code) if beta_access.invite_only() else None
    existing_email = db.scalar(
        select(User).where(func.lower(User.email) == func.lower(payload.email))
    )
    if existing_email:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cette adresse email est déjà enregistrée."
        )

    existing_username = db.scalar(
        select(User).where(func.lower(User.username) == func.lower(payload.username))
    )
    if existing_username:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Ce nom d'utilisateur est déjà pris."
        )

    user = User(
        email=payload.email,
        username=payload.username,
        password_hash=hash_password(payload.password),
        is_admin=False,
    )

    try:
        db.add(user)
        db.flush()
        if invitation is not None:
            beta_access.consume_invitation(db, invitation, user)
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(400, "Cette adresse email ou ce nom d’utilisateur est déjà pris.") from None
    except HTTPException:
        db.rollback()
        raise
    db.refresh(user)
    return user


@app.get("/check-username")
def check_username(username: str, db: Session = Depends(get_db)):
    username_clean = username.strip()
    if len(username_clean) < 3:
        return {"available": False}

    existing_username = db.scalar(
        select(User).where(func.lower(User.username) == func.lower(username_clean))
    )
    return {"available": existing_username is None}


@app.post("/login", response_model=TokenResponse, dependencies=[Depends(auth_limiter)])
def login(payload: UserLogin, db: Session = Depends(get_db)):
    user = web_auth.verify_login(db, payload.email, payload.password)

    # Record login usage log
    log = AppUsageLog(user_id=user.id, action="login")
    db.add(log)
    db.commit()

    token = create_access_token(
        {
            "sub": str(user.id),
            "email": user.email,
            "username": user.username,
            "is_admin": user.is_admin,
        }
    )

    return {
        "access_token": token,
        "token_type": "bearer",
    }


def get_current_admin_user(current_user: User = Depends(get_current_user)) -> User:
    if not current_user.is_admin or current_user.is_guest:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Vous n'avez pas les droits d'administration nécessaires."
        )
    return current_user


@app.get("/me", response_model=MeResponse)
def me(current_user: User = Depends(get_current_user)):
    return current_user


@app.get("/users/search", response_model=list[UserPublicRead])
def search_users(
    q: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    query = (
        select(User)
        .where(User.username.ilike(f"{q}%"))
        .order_by(User.username.asc())
        .limit(10)
    )

    return list(db.scalars(query).all())


@app.get("/roles", response_model=list[RoleRead])
def get_roles(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    roles = db.scalars(select(Role).order_by(Role.name.asc())).all()
    return list(roles)


@app.post("/forgot-password/request", dependencies=[Depends(forgot_limiter)])
def request_password_reset(payload: PasswordResetRequest, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(User.email == payload.email))
    if user:
        db.execute(
            delete(PasswordResetToken).where(PasswordResetToken.email == payload.email)
        )

        code = f"{secrets.randbelow(900000) + 100000}"
        expiration = datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(minutes=15)
        token_entry = PasswordResetToken(
            email=payload.email,
            token=code,
            expires_at=expiration
        )
        db.add(token_entry)
        db.commit()

        # Send real email
        send_reset_code_email(payload.email, code)

    return {"message": "Si un compte est associé à cette adresse email, un code de réinitialisation a été envoyé."}


@app.post("/forgot-password/reset", dependencies=[Depends(forgot_limiter)])
def confirm_password_reset(payload: PasswordResetConfirm, db: Session = Depends(get_db)):
    token_entry = db.scalar(
        select(PasswordResetToken).where(
            func.lower(PasswordResetToken.email) == func.lower(payload.email)
        )
    )

    if not token_entry:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Le code de réinitialisation est incorrect."
        )

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if token_entry.expires_at < now:
        db.delete(token_entry)
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Le code de réinitialisation a expiré."
        )

    if token_entry.token != payload.code:
        token_entry.attempts = getattr(token_entry, "attempts", 0) + 1
        if token_entry.attempts >= 5:
            db.delete(token_entry)
            db.commit()
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Nombre maximal de tentatives atteint. Veuillez demander un nouveau code."
            )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Le code de réinitialisation est incorrect."
        )

    user = db.scalar(select(User).where(func.lower(User.email) == func.lower(payload.email)))
    if not user:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Utilisateur introuvable."
        )

    if verify_password(payload.new_password, user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Le nouveau mot de passe doit être différent du mot de passe actuel."
        )

    user.password_hash = hash_password(payload.new_password)
    
    db.delete(token_entry)
    db.flush()
    web_auth.revoke_user_sessions(db, user.id)
    db.commit()

    return {"message": "Votre mot de passe a été réinitialisé avec succès."}


@app.get("/barathons/{barathon_id}/my-role")
def get_my_role_in_barathon(
    barathon_id: int,
    barathon: Barathon = Depends(get_barathon_with_access),
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    role_link = db.scalar(
        select(BarathonParticipantRole)
        .options(selectinload(BarathonParticipantRole.role))
        .where(
            BarathonParticipantRole.barathon_id == barathon_id,
            BarathonParticipantRole.user_id == current_user.id,
        )
    )
    if not role_link:
        return {"role": None}
    return {"role": role_link.role.name}


@app.post("/change-password")
def change_password(
    payload: PasswordChangeRequest,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_account_management_user),
):
    if not verify_password(payload.old_password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="L'ancien mot de passe est incorrect."
        )

    if verify_password(payload.new_password, current_user.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Le nouveau mot de passe doit être différent du mot de passe actuel."
        )

    current_user.password_hash = hash_password(payload.new_password)
    db.flush()
    web_auth.revoke_user_sessions(db, current_user.id)
    db.commit()

    return {"message": "Votre mot de passe a été modifié avec succès."}


@app.put("/me", response_model=UserRead)
def update_profile(
    payload: UserUpdatePayload,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_account_management_user),
):
    if payload.username.lower() != current_user.username.lower():
        # Check uniqueness of username case-insensitively
        existing_user = db.scalar(
            select(User).where(
                (func.lower(User.username) == func.lower(payload.username)) &
                (User.id != current_user.id)
            )
        )
        if existing_user:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Ce nom d'utilisateur est déjà pris."
            )
        current_user.username = payload.username
    elif payload.username != current_user.username:
        # Just a case change for the same user (e.g. "alice" -> "Alice")
        current_user.username = payload.username

    db.commit()
    return current_user


def _delete_user_data(user_to_delete: User, db: Session):
    # Take parent locks in the same order as admissions before membership and FK cascades change.
    memberships = select(BarathonParticipant.barathon_id).where(BarathonParticipant.user_id == user_to_delete.id)
    requests = select(BarathonJoinRequest.barathon_id).where(or_(
        BarathonJoinRequest.requester_id == user_to_delete.id, BarathonJoinRequest.decided_by_id == user_to_delete.id,
    ))
    db.scalars(select(Barathon.id).where(or_(
        Barathon.created_by_user_id == user_to_delete.id, Barathon.id.in_(memberships), Barathon.id.in_(requests),
    )).order_by(Barathon.id).with_for_update()).all()
    changed_queues = set(db.scalars(select(BarathonJoinRequest.barathon_id).where(
        BarathonJoinRequest.requester_id == user_to_delete.id, BarathonJoinRequest.status == "pending",
    )))
    deleted_barathons = {}
    # 1. Process barathons created by the user
    created_barathons = db.scalars(
        select(Barathon).where(Barathon.created_by_user_id == user_to_delete.id)
    ).all()

    for barathon in created_barathons:
        # Find all participant links for this barathon
        participants = db.scalars(
            select(BarathonParticipant).where(BarathonParticipant.barathon_id == barathon.id)
        ).all()
        
        # Filter out user
        other_participants = [p for p in participants if p.user_id != user_to_delete.id]

        if not other_participants:
            # User is the only participant, delete the barathon entirely.
            deleted_barathons[barathon.id] = admissions.cancel_pending(db, barathon.id)
            db.delete(barathon)
        else:
            # Reassign creator role to the first other participant
            new_creator_participant = other_participants[0]
            new_creator_user = db.get(User, new_creator_participant.user_id)
            barathon.creator = new_creator_user
            new_creator_participant.role = "creator"
            changed_queues.add(barathon.id)
            
            # Delete user's participation links for this barathon
            current_link = db.scalar(
                select(BarathonParticipant).where(
                    BarathonParticipant.barathon_id == barathon.id,
                    BarathonParticipant.user_id == user_to_delete.id
                )
            )
            if current_link:
                db.delete(current_link)

            # Delete user's assigned role in BarathonParticipantRole
            current_role_entry = db.scalar(
                select(BarathonParticipantRole).where(
                    BarathonParticipantRole.barathon_id == barathon.id,
                    BarathonParticipantRole.user_id == user_to_delete.id
                )
            )
            if current_role_entry:
                db.delete(current_role_entry)

    # 2. Process other barathons joined by the user (where they are not creator)
    joined_links = db.scalars(
        select(BarathonParticipant).where(
            BarathonParticipant.user_id == user_to_delete.id,
            BarathonParticipant.role != "creator"
        )
    ).all()

    for link in joined_links:
        db.delete(link)
        
        role_entry = db.scalar(
            select(BarathonParticipantRole).where(
                BarathonParticipantRole.barathon_id == link.barathon_id,
                BarathonParticipantRole.user_id == user_to_delete.id
            )
        )
        if role_entry:
            db.delete(role_entry)

    # 3. Purge password reset tokens associated with the user's email
    db.execute(
        delete(PasswordResetToken).where(
            func.lower(PasswordResetToken.email) == func.lower(user_to_delete.email)
        )
    )

    # 4. Révocation RGPD et purge des données Photo Mystère
    try:
        from app.services.photo_service import PhotoService
        PhotoService.revoke_user_all_photos(db, user_to_delete.id, commit=False)
    except Exception:
        pass

    # 5. Delete the user
    db.delete(user_to_delete)
    return deleted_barathons, changed_queues


async def notify_deleted_user_admissions(db: Session, deleted_barathons: dict, changed_queues: set) -> None:
    for barathon_id in deleted_barathons:
        ws_manager.invalidate_barathon_connections(barathon_id, reason="Barathon deleted")
    for barathon_id, cancelled in deleted_barathons.items():
        await websocket_service.notify_admissions_changed(db, barathon_id, cancelled)
    for barathon_id in changed_queues.difference(deleted_barathons):
        await websocket_service.notify_admissions_changed(db, barathon_id, [])


@app.delete("/me")
async def delete_my_account(
    request: Request, response: Response,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_account_management_user),
):
    target_user_id = current_user.id
    affected_barathon_ids = {
        b_id
        for b_id, locs in ws_manager.barathon_locations.items()
        if target_user_id in locs
    } | {
        b_id
        for b_id, user_sockets in ws_manager.barathon_user_sockets.items()
        if target_user_id in user_sockets
    }

    deleted_barathons, changed_queues = _delete_user_data(current_user, db)
    db.commit()

    # Disconnect, close active WebSockets, purge RAM locations, and expire markers for peers
    await ws_manager.disconnect_and_close_user(target_user_id, code=1008, reason="User deleted")
    if affected_barathon_ids:
        await ws_manager.broadcast_many_to_barathons(
            [
                (
                    b_id,
                    {
                        "type": "FRIEND_LOCATION_EXPIRED",
                        "barathon_id": b_id,
                        "payload": {"user_id": target_user_id},
                    },
                )
                for b_id in sorted(affected_barathon_ids)
            ]
        )

    await notify_deleted_user_admissions(db, deleted_barathons, changed_queues)

    if web_auth.COOKIE_NAME in request.cookies:
        response.delete_cookie(web_auth.COOKIE_NAME, httponly=True, secure=True, samesite="strict")
    return {"message": "Votre compte et toutes vos données associées ont été supprimés conformément au RGPD."}


@app.get("/me/stats", response_model=UserStatsResponse)
def get_my_stats(
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    # 1. Barathons created by current user
    barathons_created = db.scalar(
        select(func.count(Barathon.id)).where(Barathon.created_by_user_id == current_user.id)
    ) or 0

    # 2. Barathons completed/stopped where user participated
    barathons_completed = db.scalar(
        select(func.count(Barathon.id))
        .join(BarathonParticipant, BarathonParticipant.barathon_id == Barathon.id)
        .where(
            BarathonParticipant.user_id == current_user.id,
            Barathon.status.in_(["completed", "stopped"])
        )
    ) or 0

    # 3. Total completed stops (bars visited) in barathons the user participated in
    bars_visited = db.scalar(
        select(func.count(BarathonStop.id))
        .join(Barathon, Barathon.id == BarathonStop.barathon_id)
        .join(BarathonParticipant, BarathonParticipant.barathon_id == Barathon.id)
        .where(
            BarathonParticipant.user_id == current_user.id,
            BarathonStop.is_completed == True
        )
    ) or 0

    return {
        "barathons_created": barathons_created,
        "barathons_completed": barathons_completed,
        "bars_visited": bars_visited
    }


# ==========================================
# ADMIN ENDPOINTS (Secured by get_current_admin_user)
# ==========================================

@app.get("/admin/stats")
def get_global_stats(
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    total_users = db.scalar(select(func.count(User.id))) or 0
    total_barathons = db.scalar(select(func.count(Barathon.id))) or 0
    total_stops = db.scalar(select(func.count(BarathonStop.id))) or 0
    
    return {
        "total_users": total_users,
        "total_barathons": total_barathons,
        "total_stops": total_stops,
    }


def parse_label_datetime(label):
    if isinstance(label, datetime):
        return label
    if isinstance(label, str):
        try:
            return datetime.fromisoformat(label)
        except ValueError:
            try:
                return datetime.strptime(label.split(".")[0], "%Y-%m-%d %H:%M:%S")
            except ValueError:
                return datetime.strptime(label[:10], "%Y-%m-%d")
    return label


@app.get("/admin/stats/users-registration")
def get_users_registration_stats(
    period: str = "day",
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    if period not in ("day", "month", "year"):
        raise HTTPException(status_code=400, detail="Période invalide")

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if period == "day":
        start_date = now - timedelta(days=30)
        trunc = func.date_trunc('day', User.created_at)
    elif period == "month":
        start_date = now - timedelta(days=365)
        trunc = func.date_trunc('month', User.created_at)
    else:
        start_date = now - timedelta(days=365 * 5)
        trunc = func.date_trunc('year', User.created_at)

    query = (
        select(trunc.label('label'), func.count(User.id).label('count'))
        .where(User.created_at >= start_date)
        .group_by(trunc)
        .order_by(trunc.asc())
    )

    results = db.execute(query).all()
    
    data = []
    for r in results:
        label_dt = parse_label_datetime(r.label)
        if period == "day":
            label_str = label_dt.strftime("%d/%m")
        elif period == "month":
            label_str = label_dt.strftime("%m/%y")
        else:
            label_str = label_dt.strftime("%Y")
        data.append({"label": label_str, "value": r.count})
        
    return data


@app.get("/admin/stats/app-usage")
def get_app_usage_stats(
    period: str = "day",
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    if period not in ("day", "month", "year"):
        raise HTTPException(status_code=400, detail="Période invalide")

    now = datetime.now(timezone.utc).replace(tzinfo=None)
    if period == "day":
        start_date = now - timedelta(days=30)
        trunc = func.date_trunc('day', AppUsageLog.created_at)
    elif period == "month":
        start_date = now - timedelta(days=365)
        trunc = func.date_trunc('month', AppUsageLog.created_at)
    else:
        start_date = now - timedelta(days=365 * 5)
        trunc = func.date_trunc('year', AppUsageLog.created_at)

    query = (
        select(trunc.label('label'), AppUsageLog.action.label('action'), func.count(AppUsageLog.id).label('count'))
        .where(AppUsageLog.created_at >= start_date)
        .group_by(trunc, AppUsageLog.action)
        .order_by(trunc.asc())
    )
    
    results = db.execute(query).all()
    
    temp_dict = {}
    for r in results:
        label_dt = parse_label_datetime(r.label)
        if period == "day":
            label_str = label_dt.strftime("%d/%m")
        elif period == "month":
            label_str = label_dt.strftime("%m/%y")
        else:
            label_str = label_dt.strftime("%Y")
            
        if label_str not in temp_dict:
            temp_dict[label_str] = {"label": label_str, "login": 0, "use_app": 0}
            
        temp_dict[label_str][r.action] = r.count
        
    return list(temp_dict.values())


@app.get("/admin/partner-events/{event_id}/stats")
def get_event_stats(
    event_id: int,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    event = db.get(PartnerEvent, event_id)
    if not event:
        raise HTTPException(status_code=404, detail="Événement introuvable")

    trunc = func.date_trunc('day', PartnerEventUser.joined_at)
    query = (
        select(trunc.label('label'), func.count(PartnerEventUser.id).label('count'))
        .where(PartnerEventUser.event_id == event_id)
        .group_by(trunc)
        .order_by(trunc.asc())
    )
    
    results = db.execute(query).all()
    
    data = []
    cumulative = 0
    for r in results:
        label_dt = parse_label_datetime(r.label)
        label_str = label_dt.strftime("%d/%m")
        cumulative += r.count
        data.append({"label": label_str, "value": cumulative})
        
    return data


@app.post("/analytics/log")
def log_analytics(
    action: str,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if action not in ("login", "use_app"):
        raise HTTPException(status_code=400, detail="Action non autorisée")
    log = AppUsageLog(user_id=current_user.id, action=action)
    db.add(log)
    db.commit()
    return {"status": "success"}


@app.get("/admin/users", response_model=list[AdminUserRead])
def get_all_users(
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    users = db.scalars(select(User).order_by(User.id.asc())).all()
    return users


@app.get("/admin/beta-invitations", response_model=list[BetaInvitationRead])
def list_beta_invitations(db: Session = Depends(get_db), admin_user: User = Depends(get_current_admin_user)):
    return db.scalars(select(BetaInvitation).order_by(BetaInvitation.id.desc())).all()


@app.post("/admin/beta-invitations", response_model=BetaInvitationIssued, status_code=201)
def issue_beta_invitation(payload: BetaInvitationCreate, db: Session = Depends(get_db),
                          admin_user: User = Depends(get_current_admin_user)):
    invitation, code = beta_access.create_invitation(db, payload.expires_in_hours)
    return BetaInvitationIssued(**BetaInvitationRead.model_validate(invitation).model_dump(), code=code)


@app.post("/admin/beta-invitations/{invitation_id}/revoke", response_model=BetaInvitationRead)
def revoke_beta_invitation(invitation_id: int, db: Session = Depends(get_db),
                            admin_user: User = Depends(get_current_admin_user)):
    return beta_access.revoke_invitation(db, invitation_id)


@app.post("/admin/users/{user_id}/revoke-access", status_code=204)
async def revoke_member_access(user_id: int, db: Session = Depends(get_db),
                               admin_user: User = Depends(get_current_admin_user)):
    await run_in_threadpool(beta_access.revoke_member, db, user_id)
    await ws_manager.disconnect_and_close_user(user_id, code=1008, reason="Access revoked")


@app.put("/admin/users/{user_id}/toggle-admin", response_model=UserRead)
def toggle_user_admin(
    user_id: int,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    if user_id == admin_user.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Vous ne pouvez pas modifier votre propre rôle d'administrateur."
        )
    user = db.scalar(select(User).where(User.id == user_id).with_for_update())
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable.")
    
    if not user.is_active:
        raise HTTPException(403, "Ce compte est désactivé.")
    user.is_admin = not user.is_admin
    db.commit()
    db.refresh(user)
    return user


@app.delete("/admin/users/{user_id}")
async def delete_user_by_admin(
    user_id: int,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    if user_id == admin_user.id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Vous ne pouvez pas supprimer votre propre compte depuis le dashboard."
        )
    user = db.get(User, user_id)
    if not user:
        raise HTTPException(status_code=404, detail="Utilisateur introuvable.")

    target_id = user.id
    deleted_barathons, changed_queues = _delete_user_data(user, db)
    db.commit()

    # Disconnect, close active WebSockets and purge in-memory locations
    await ws_manager.disconnect_and_close_user(target_id, code=1008, reason="User deleted")
    await notify_deleted_user_admissions(db, deleted_barathons, changed_queues)

    return {"message": "Utilisateur supprimé avec succès."}


# ==========================================
# ADMIN PARTNER EVENTS & MAP FILTERS CRUD
# ==========================================

from typing import Optional
from pydantic import BaseModel, Field

class AdminPartnerEventCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    code: str = Field(..., min_length=1, max_length=50)
    description: Optional[str] = None
    is_active: bool = True
    start_date: Optional[datetime] = None
    end_date: Optional[datetime] = None
    requires_ticket: bool = False

class AdminPartnerEventUpdate(BaseModel):
    name: Optional[str] = None
    code: Optional[str] = None
    description: Optional[str] = None
    is_active: Optional[bool] = None
    start_date: Optional[datetime] = None
    end_date: Optional[datetime] = None
    requires_ticket: Optional[bool] = None

class AdminMapFilterCreate(BaseModel):
    key: str = Field(..., min_length=1, max_length=50)
    label: str = Field(..., min_length=1, max_length=100)
    icon: str = Field(..., min_length=1, max_length=100)
    osm_query: str
    google_type: Optional[str] = None
    is_global: bool = True

class AdminMapFilterUpdate(BaseModel):
    key: Optional[str] = None
    label: Optional[str] = None
    icon: Optional[str] = None
    osm_query: Optional[str] = None
    google_type: Optional[str] = None
    is_global: Optional[bool] = None


@app.get("/admin/partner-events")
def admin_get_partner_events(
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    events = db.scalars(
        select(PartnerEvent)
        .options(selectinload(PartnerEvent.filters))
        .order_by(PartnerEvent.id.desc())
    ).all()
    
    result = []
    for e in events:
      result.append({
          "id": e.id,
          "name": e.name,
          "code": e.code,
          "description": e.description,
          "is_active": e.is_active,
          "start_date": e.start_date.isoformat() if e.start_date else None,
          "end_date": e.end_date.isoformat() if e.end_date else None,
          "requires_ticket": e.requires_ticket,
          "created_at": e.created_at,
          "filters": [{"id": f.id, "key": f.key, "label": f.label} for f in e.filters]
      })
    return result


@app.post("/admin/partner-events")
def admin_create_partner_event(
    payload: AdminPartnerEventCreate,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    existing = db.scalar(select(PartnerEvent).where(PartnerEvent.code == payload.code.strip()))
    if existing:
        raise HTTPException(status_code=400, detail="Un événement partenaire avec ce code existe déjà.")
    
    event = PartnerEvent(
        name=payload.name.strip(),
        code=payload.code.strip().upper(),
        description=payload.description.strip() if payload.description else None,
        is_active=payload.is_active,
        start_date=payload.start_date,
        end_date=payload.end_date,
        requires_ticket=payload.requires_ticket
    )
    db.add(event)
    db.commit()
    db.refresh(event)
    return event


@app.put("/admin/partner-events/{event_id}")
def admin_update_partner_event(
    event_id: int,
    payload: AdminPartnerEventUpdate,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    event = db.get(PartnerEvent, event_id)
    if not event:
        raise HTTPException(status_code=404, detail="Événement partenaire introuvable.")
    
    if payload.name is not None:
        event.name = payload.name.strip()
    if payload.code is not None:
        code_clean = payload.code.strip().upper()
        if code_clean != event.code:
            existing = db.scalar(select(PartnerEvent).where(PartnerEvent.code == code_clean))
            if existing:
                raise HTTPException(status_code=400, detail="Un événement partenaire avec ce code existe déjà.")
            event.code = code_clean
    if payload.description is not None:
        event.description = payload.description.strip() if payload.description else None
    if payload.is_active is not None:
        event.is_active = payload.is_active
    if payload.start_date is not None:
        event.start_date = payload.start_date
    if payload.end_date is not None:
        event.end_date = payload.end_date
    if payload.requires_ticket is not None:
        event.requires_ticket = payload.requires_ticket
        
    db.commit()
    db.refresh(event)
    return event


@app.delete("/admin/partner-events/{event_id}")
def admin_delete_partner_event(
    event_id: int,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    event = db.get(PartnerEvent, event_id)
    if not event:
        raise HTTPException(status_code=404, detail="Événement partenaire introuvable.")
    
    db.delete(event)
    db.commit()
    return {"message": "Événement partenaire supprimé avec succès."}


class AdminGenerateTicketsPayload(BaseModel):
    count: int = Field(..., ge=1, le=1000)


@app.post("/admin/partner-events/{event_id}/tickets/generate")
def admin_generate_partner_event_tickets(
    event_id: int,
    payload: AdminGenerateTicketsPayload,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    event = db.get(PartnerEvent, event_id)
    if not event:
        raise HTTPException(status_code=404, detail="Événement partenaire introuvable.")
    
    import secrets
    import string
    chars = string.ascii_uppercase + string.digits
    generated_tickets = []
    
    for _ in range(payload.count):
        while True:
            code1 = "".join(secrets.choice(chars) for _ in range(4))
            code2 = "".join(secrets.choice(chars) for _ in range(4))
            code = f"PR-{code1}-{code2}"
            existing = db.scalar(select(EventTicket).where(EventTicket.ticket_code == code))
            if not existing:
                break
        
        ticket = EventTicket(event_id=event_id, ticket_code=code)
        db.add(ticket)
        generated_tickets.append(ticket)
        
    db.commit()
    return [{"id": t.id, "ticket_code": t.ticket_code, "is_used": t.is_used} for t in generated_tickets]


@app.get("/admin/partner-events/{event_id}/tickets")
def admin_list_partner_event_tickets(
    event_id: int,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    event = db.get(PartnerEvent, event_id)
    if not event:
        raise HTTPException(status_code=404, detail="Événement partenaire introuvable.")
        
    tickets = db.scalars(
        select(EventTicket)
        .options(selectinload(EventTicket.used_by_user))
        .where(EventTicket.event_id == event_id)
        .order_by(EventTicket.id.desc())
    ).all()
    
    result = []
    for t in tickets:
        result.append({
            "id": t.id,
            "ticket_code": t.ticket_code,
            "is_used": t.is_used,
            "used_by_username": t.used_by_user.username if t.used_by_user else None,
            "used_at": t.used_at.isoformat() if t.used_at else None
        })
    return result


@app.get("/admin/map-filters")
def admin_get_map_filters(
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    filters = db.scalars(select(MapFilter).order_by(MapFilter.id.desc())).all()
    return filters


@app.post("/admin/map-filters")
def admin_create_map_filter(
    payload: AdminMapFilterCreate,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    existing = db.scalar(select(MapFilter).where(MapFilter.key == payload.key.strip()))
    if existing:
        raise HTTPException(status_code=400, detail="Un filtre avec cette clé existe déjà.")
    
    m_filter = MapFilter(
        key=payload.key.strip(),
        label=payload.label.strip(),
        icon=payload.icon.strip(),
        osm_query=payload.osm_query.strip(),
        google_type=payload.google_type.strip() if payload.google_type else None,
        is_global=payload.is_global
    )
    db.add(m_filter)
    db.commit()
    db.refresh(m_filter)
    return m_filter


@app.put("/admin/map-filters/{filter_id}")
def admin_update_map_filter(
    filter_id: int,
    payload: AdminMapFilterUpdate,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    m_filter = db.get(MapFilter, filter_id)
    if not m_filter:
        raise HTTPException(status_code=404, detail="Filtre introuvable.")
    
    if payload.key is not None:
        key_clean = payload.key.strip()
        if key_clean != m_filter.key:
            existing = db.scalar(select(MapFilter).where(MapFilter.key == key_clean))
            if existing:
                raise HTTPException(status_code=400, detail="Un filtre avec cette clé existe déjà.")
            m_filter.key = key_clean
    if payload.label is not None:
        m_filter.label = payload.label.strip()
    if payload.icon is not None:
        m_filter.icon = payload.icon.strip()
    if payload.osm_query is not None:
        m_filter.osm_query = payload.osm_query.strip()
    if payload.google_type is not None:
        m_filter.google_type = payload.google_type.strip() if payload.google_type else None
    if payload.is_global is not None:
        m_filter.is_global = payload.is_global
        
    db.commit()
    db.refresh(m_filter)
    return m_filter


@app.delete("/admin/map-filters/{filter_id}")
def admin_delete_map_filter(
    filter_id: int,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    m_filter = db.get(MapFilter, filter_id)
    if not m_filter:
        raise HTTPException(status_code=404, detail="Filtre introuvable.")
    
    db.delete(m_filter)
    db.commit()
    return {"message": "Filtre supprimé avec succès."}


@app.post("/admin/partner-events/{event_id}/filters/{filter_id}")
def admin_link_filter_to_event(
    event_id: int,
    filter_id: int,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    event = db.scalar(
        select(PartnerEvent)
        .options(selectinload(PartnerEvent.filters))
        .where(PartnerEvent.id == event_id)
    )
    m_filter = db.get(MapFilter, filter_id)
    
    if not event or not m_filter:
        raise HTTPException(status_code=404, detail="Événement ou filtre introuvable.")
    
    if m_filter not in event.filters:
        event.filters.append(m_filter)
        db.commit()
        db.refresh(event)
        
    return {
        "id": event.id,
        "name": event.name,
        "filters": [{"id": f.id, "key": f.key, "label": f.label} for f in event.filters]
    }


@app.delete("/admin/partner-events/{event_id}/filters/{filter_id}")
def admin_unlink_filter_from_event(
    event_id: int,
    filter_id: int,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    event = db.scalar(
        select(PartnerEvent)
        .options(selectinload(PartnerEvent.filters))
        .where(PartnerEvent.id == event_id)
    )
    m_filter = db.get(MapFilter, filter_id)
    
    if not event or not m_filter:
        raise HTTPException(status_code=404, detail="Événement ou filtre introuvable.")
    
    if m_filter in event.filters:
        event.filters.remove(m_filter)
        db.commit()
        db.refresh(event)
        
    return {
        "id": event.id,
        "name": event.name,
        "filters": [{"id": f.id, "key": f.key, "label": f.label} for f in event.filters]
    }


@app.get("/admin/partner-events/{event_id}/spots", response_model=list[PartnerEventSpotRead])
def admin_get_event_spots(
    event_id: int,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    event = db.get(PartnerEvent, event_id)
    if not event:
        raise HTTPException(status_code=404, detail="Événement partenaire introuvable.")
    spots = db.scalars(
        select(PartnerEventSpot)
        .where(PartnerEventSpot.event_id == event_id)
        .order_by(PartnerEventSpot.id.desc())
    ).all()
    return list(spots)


@app.post("/admin/partner-events/{event_id}/spots", response_model=PartnerEventSpotRead)
def admin_create_event_spot(
    event_id: int,
    payload: PartnerEventSpotCreate,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    event = db.get(PartnerEvent, event_id)
    if not event:
        raise HTTPException(status_code=404, detail="Événement partenaire introuvable.")
    
    # Validate spot type against global and event-specific filters
    global_filters = db.scalars(
        select(MapFilter).where(MapFilter.is_global == True)
    ).all()
    global_keys = {f.key for f in global_filters}

    if event.filters:
        allowed_keys = global_keys | {f.key for f in event.filters}
    else:
        allowed_keys = global_keys | {"security", "water", "first_aid", "other"}

    spot_type_stripped = payload.spot_type.strip()
    if spot_type_stripped not in allowed_keys:
        raise HTTPException(
            status_code=400,
            detail=f"Le type de point '{spot_type_stripped}' n'est pas autorisé pour cet événement. Les types autorisés sont : {', '.join(sorted(allowed_keys))}"
        )
    
    spot = PartnerEventSpot(
        event_id=event_id,
        name=payload.name.strip(),
        spot_type=spot_type_stripped,
        latitude=payload.latitude,
        longitude=payload.longitude,
        description=payload.description.strip() if payload.description else None
    )
    db.add(spot)
    db.commit()
    db.refresh(spot)
    return spot


@app.delete("/admin/partner-events/{event_id}/spots/{spot_id}")
def admin_delete_event_spot(
    event_id: int,
    spot_id: int,
    db: Session = Depends(get_db),
    admin_user: User = Depends(get_current_admin_user),
):
    spot = db.scalar(
        select(PartnerEventSpot).where(
            PartnerEventSpot.id == spot_id,
            PartnerEventSpot.event_id == event_id
        )
    )
    if not spot:
        raise HTTPException(status_code=404, detail="Point partenaire introuvable.")
    db.delete(spot)
    db.commit()
    return {"message": "Point partenaire supprimé avec succès."}



