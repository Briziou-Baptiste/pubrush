import hashlib
import re
import secrets
from datetime import timedelta, timezone
from typing import Optional

from fastapi import HTTPException, Request, Response
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from app.models import User, WebSession, WsTicket, utc_now
from app.schemas import UserRead, WebSessionResponse
from app.security import verify_password

COOKIE_NAME = "__Host-pubrush_session"
CSRF_HEADER = "X-CSRF-Token"
SESSION_TTL = 24 * 60 * 60
TICKET_TTL = 30
WS_PROTOCOL = "pubrush.v1"
WS_TICKET_PREFIX = "ticket."
SECRET_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})


def verify_login(db: Session, email: str, password: str, *, lock: bool = False) -> User:
    query = select(User).where(func.lower(User.email) == func.lower(email)).execution_options(populate_existing=True)
    user = db.scalar(query.with_for_update() if lock else query)
    if user is None or not verify_password(password, user.password_hash) or not user.is_active:
        raise HTTPException(401, "Email ou mot de passe incorrect")
    return user


def valid_secret(value: Optional[str]) -> bool:
    return value is not None and SECRET_PATTERN.fullmatch(value) is not None


def digest(secret: str) -> str:
    return hashlib.sha256(secret.encode("ascii")).hexdigest()


def csrf_token(secret: str) -> str:
    return digest("csrf:" + secret)


def require_origin(request: Request, *, allow_missing: bool = False) -> None:
    origins = request.headers.getlist("origin")
    if origins == [request.app.state.web_origin] or (allow_missing and not origins):
        return
    raise HTTPException(403, "Origine web non autorisée.")


def find_session(db: Session, secret: Optional[str]) -> Optional[WebSession]:
    if not valid_secret(secret):
        return None
    return db.scalar(select(WebSession).join(User, User.id == WebSession.user_id).where(
        User.is_active.is_(True), WebSession.digest == digest(secret), WebSession.expires_at > utc_now(),
    ).execution_options(populate_existing=True))


def require_session(request: Request, db: Session) -> WebSession:
    safe = request.method in SAFE_METHODS
    require_origin(request, allow_missing=safe)
    secret = request.cookies.get(COOKIE_NAME)
    session = find_session(db, secret)
    if session is None:
        raise HTTPException(401, "Session web invalide ou expirée.")
    if not safe:
        tokens = request.headers.getlist(CSRF_HEADER)
        expected = csrf_token(secret)
        if len(tokens) != 1 or not secrets.compare_digest(tokens[0].encode("utf-8"), expected.encode("ascii")):
            raise HTTPException(403, "Protection CSRF invalide.")
    return session


def revoke_session(db: Session, secret: Optional[str]) -> None:
    if valid_secret(secret):
        db.execute(delete(WebSession).where(WebSession.digest == digest(secret)))


def revoke_user_sessions(db: Session, user_id: int) -> None:
    db.execute(delete(WebSession).where(WebSession.user_id == user_id))


def session_payload(user: User, secret: str, session: WebSession) -> WebSessionResponse:
    return WebSessionResponse(
        user=UserRead.model_validate(user),
        csrf_token=csrf_token(secret),
        expires_at=session.expires_at.replace(tzinfo=timezone.utc),
    )


def start_session(
    db: Session, request: Request, response: Response, user: User, *, participant_id: Optional[int] = None,
) -> WebSessionResponse:
    secret = secrets.token_urlsafe(32)
    session = WebSession(
        digest=digest(secret), user_id=user.id, participant_id=participant_id,
        expires_at=utc_now() + timedelta(seconds=SESSION_TTL),
    )
    revoke_session(db, request.cookies.get(COOKIE_NAME))
    db.add(session)
    payload = session_payload(user, secret, session)
    db.commit()
    response.set_cookie(COOKIE_NAME, secret, max_age=SESSION_TTL, httponly=True, secure=True, samesite="strict")
    return payload


def issue_ticket(
    db: Session, target: str, *, session_digest: Optional[str] = None, admission_id: Optional[str] = None,
) -> dict:
    secret = secrets.token_urlsafe(32)
    db.add(WsTicket(
        digest=digest(secret), target=target, session_digest=session_digest, admission_id=admission_id,
        expires_at=utc_now() + timedelta(seconds=TICKET_TTL),
    ))
    db.commit()
    return {"ticket": secret, "expires_in": TICKET_TTL}


def consume_ticket(
    db: Session, secret: str, target: str, *, session_digest: Optional[str] = None, admission_id: Optional[str] = None,
) -> bool:
    if not valid_secret(secret):
        return False
    # Conditional DELETE is atomic across processes. Commit before the socket is accepted.
    consumed = db.scalar(delete(WsTicket).where(
        WsTicket.digest == digest(secret), WsTicket.target == target,
        WsTicket.expires_at > utc_now(),
        WsTicket.session_digest == session_digest, WsTicket.admission_id == admission_id,
    ).returning(WsTicket.expires_at))
    db.commit()
    return consumed is not None and consumed > utc_now()


def prune_expired(db: Session) -> None:
    now = utc_now()
    for model in (WsTicket, WebSession):
        expired = select(model.digest).where(model.expires_at <= now).order_by(model.expires_at).limit(1000)
        db.execute(delete(model).where(model.digest.in_(expired)))
    db.commit()
