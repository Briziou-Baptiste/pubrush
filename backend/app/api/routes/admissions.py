"""REST contract for pending and approved barathon admissions."""

from datetime import datetime, timezone
from typing import Literal, Optional
from uuid import uuid4

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.deps.auth import get_current_user, get_optional_user
from app.db import get_db
from app.models import BarathonJoinRequest, BarathonParticipant, User, utc_now
from app.schemas import InvitationMode, TokenResponse, WebSessionResponse
from app.services import admission_service as admissions, web_auth
from app.services.websocket_service import websocket_service
from app.websocket.registry import ws_manager

router = APIRouter(prefix="/barathons", tags=["barathon admissions"])


def no_store(response: Response) -> None:
    response.headers.update(admissions.NO_STORE)


class InvitationLookup(BaseModel):
    join_code: str = Field(min_length=3, max_length=20)


class AdmissionSubmit(InvitationLookup):
    username: Optional[str] = Field(default=None, min_length=2, max_length=30)


class AdmissionState(BaseModel):
    id: Optional[str] = None
    status: Literal["pending", "approved", "rejected", "cancelled"]
    expires_at: Optional[datetime] = None
    barathon_id: Optional[int] = None


class QueueEntry(BaseModel):
    id: str
    username: str
    created_at: datetime
    expires_at: datetime


class Decision(BaseModel):
    decision: Literal["approve", "reject"]


class InvitationRevision(BaseModel):
    revision: int = Field(ge=0, strict=True)


class InvitationUpdate(InvitationRevision):
    mode: InvitationMode


class DelegationUpdate(BaseModel):
    role: Literal["participant", "co_host"]


def state_of(join_request: BarathonJoinRequest) -> AdmissionState:
    status = admissions.request_state(join_request)
    return AdmissionState(
        id=join_request.id,
        status=status,
        expires_at=join_request.expires_at.replace(tzinfo=timezone.utc),
        barathon_id=join_request.barathon_id if status == "approved" else None,
    )


def replay_submission(
    db: Session, digest: str, user: Optional[User], key: Optional[str], response: Response,
) -> Optional[AdmissionState]:
    previous = db.scalar(select(BarathonJoinRequest).where(BarathonJoinRequest.key_digest == digest))
    if previous is None:
        return None
    admissions.require_request_owner(previous, user, key)
    state = state_of(previous)
    response.status_code = 202 if state.status == "pending" else 200
    return state


@router.post("/invitations/lookup", dependencies=[Depends(no_store)])
async def lookup_invitation(payload: InvitationLookup, request: Request, db: Session = Depends(get_db)):
    await admissions.invite_lookup_limit(request)
    barathon = admissions.find_by_code(db, payload.join_code)
    admissions.require_joinable(barathon)
    result = {"mode": barathon.invitation_mode}
    # Restricted invitations disclose only the mode before approval.
    if barathon.invitation_mode == "open_code":
        result.update(name=barathon.name, start_datetime=barathon.start_datetime,
                      creator_username=barathon.creator.username if barathon.creator else None)
    return result


@router.post("/admissions", response_model=AdmissionState, response_model_exclude_none=True, dependencies=[Depends(no_store)])
async def submit_admission(
    payload: AdmissionSubmit, request: Request, response: Response,
    key: Optional[str] = Header(default=None, alias="X-Admission-Key"),
    user: Optional[User] = Depends(get_optional_user), db: Session = Depends(get_db),
):
    await admissions.admission_submit_limit(request)
    digest = admissions.key_digest(key)
    if user is not None and user.is_guest:
        raise admissions.error(403, "Utilisez une nouvelle session d’invité.")
    username = payload.username.strip() if payload.username is not None else None
    if user is None and (not username or len(username) < 2):
        raise admissions.error(422, "Pseudo invité requis.")
    if user is not None:
        admissions.admission_submit_limit.check_key(f"user:{user.id}")

    replay = replay_submission(db, digest, user, key, response)
    if replay is not None:
        return replay
    try:
        barathon = admissions.find_by_code(db, payload.join_code, lock=True)
    except HTTPException:
        replay = replay_submission(db, digest, user, key, response)
        if replay is not None:
            return replay
        raise
    replay = replay_submission(db, digest, user, key, response)
    if replay is not None:
        return replay

    if user is not None and admissions.is_member(db, barathon, user.id):
        return AdmissionState(status="approved", barathon_id=barathon.id)
    admissions.require_joinable(barathon)
    now = utc_now()
    cancelled = admissions.cancel_pending(db, barathon.id, expired_only=True)
    if user is not None:
        previous = db.scalar(admissions.pending_queue(barathon.id).where(
            BarathonJoinRequest.requester_id == user.id,
        ))
        if previous is not None:
            response.status_code = 409
            response.headers["X-Error-Code"] = "ADMISSION_ALREADY_PENDING"
            return state_of(previous)
    if barathon.invitation_mode == "manual_approval":
        pending = db.scalar(select(func.count()).select_from(admissions.pending_queue(barathon.id).subquery()))
        if pending >= admissions.MAX_PENDING:
            raise admissions.error(429, "La salle d’attente est pleine.", "ADMISSION_QUEUE_FULL")

    join_request = BarathonJoinRequest(
        id=uuid4().hex, barathon_id=barathon.id, requester_id=user.id if user is not None else None,
        guest_name=username if user is None else None, key_digest=digest, status="pending", created_at=now,
        expires_at=now + admissions.REQUEST_TTL,
    )
    db.add(join_request)
    member = None
    try:
        # Flush the unique key before any guest-account work.
        db.flush()
        if barathon.invitation_mode == "open_code":
            member = admissions.approve_request(db, barathon, join_request)
        db.commit()
    except IntegrityError:
        db.rollback()
        replay = replay_submission(db, digest, user, key, response)
        if replay is None:
            raise
        return replay

    await websocket_service.notify_admissions_changed(db, barathon.id, cancelled)
    if member is not None:
        response.status_code = 201
        await websocket_service.notify_admitted_member(db, member)
    else:
        response.status_code = 202
    return state_of(join_request)


@router.get("/admissions/{request_id}", response_model=AdmissionState, response_model_exclude_none=True, dependencies=[Depends(no_store)])
def get_admission(
    request_id: str, key: Optional[str] = Header(default=None, alias="X-Admission-Key"),
    user: Optional[User] = Depends(get_optional_user), db: Session = Depends(get_db),
):
    join_request = admissions.get_request(db, request_id)
    admissions.require_request_owner(join_request, user, key)
    return state_of(join_request)


@router.post("/admissions/{request_id}/cancel", response_model=AdmissionState, response_model_exclude_none=True, dependencies=[Depends(no_store)])
async def cancel_admission(
    request_id: str, key: Optional[str] = Header(default=None, alias="X-Admission-Key"),
    user: Optional[User] = Depends(get_optional_user), db: Session = Depends(get_db),
):
    join_request = admissions.get_request(db, request_id)
    admissions.require_request_owner(join_request, user, key)
    admissions.lock_barathon(db, join_request.barathon_id)
    join_request = admissions.get_request(db, request_id)
    admissions.require_request_owner(join_request, user, key)
    state = admissions.request_state(join_request)
    if state == "cancelled":
        return state_of(join_request)
    if state != "pending":
        raise admissions.error(409, "La demande a déjà été traitée.", "ADMISSION_DECIDED")
    admissions.settle_request(join_request, "cancelled", actor_id=user.id if user is not None else None)
    db.commit()
    await websocket_service.notify_admission_request(db, join_request)
    return state_of(join_request)


def approved_guest(db: Session, request_id: str, key: Optional[str]) -> tuple[User, BarathonParticipant]:
    join_request = admissions.get_request(db, request_id)
    admissions.require_request_owner(join_request, None, key)
    admissions.lock_barathon(db, join_request.barathon_id)
    join_request = admissions.get_request(db, request_id)
    if admissions.request_state(join_request) != "approved":
        raise admissions.error(409, "La demande ne donne pas accès au barathon.", "ADMISSION_NOT_APPROVED")
    member = db.get(BarathonParticipant, join_request.participant_id, populate_existing=True)
    if member is None or member.barathon_id != join_request.barathon_id or member.user_id != join_request.requester_id:
        raise admissions.error(409, "L’accès a été révoqué.", "ADMISSION_NOT_APPROVED")
    guest = db.get(User, member.user_id)
    if guest is None or not guest.is_guest or not guest.is_active:
        raise admissions.error(409, "L’accès a été révoqué.", "ADMISSION_NOT_APPROVED")
    return guest, member


@router.post("/admissions/{request_id}/session", response_model=TokenResponse, dependencies=[Depends(no_store)])
async def recover_guest_session(
    request_id: str, request: Request, key: Optional[str] = Header(default=None, alias="X-Admission-Key"),
    db: Session = Depends(get_db),
):
    await admissions.admission_resume_limit(request)
    guest, _ = approved_guest(db, request_id, key)
    return TokenResponse(access_token=admissions.guest_token(guest))


@router.post("/admissions/{request_id}/web-session", response_model=WebSessionResponse, dependencies=[Depends(no_store)])
async def recover_guest_web_session(
    request_id: str, request: Request, response: Response,
    key: Optional[str] = Header(default=None, alias="X-Admission-Key"), db: Session = Depends(get_db),
):
    web_auth.require_origin(request)
    await admissions.admission_resume_limit(request)
    guest, member = approved_guest(db, request_id, key)
    previous = request.cookies.get(web_auth.COOKIE_NAME)
    session = web_auth.find_session(db, previous)
    if session is not None and session.user_id == guest.id and session.participant_id == member.id:
        return web_auth.session_payload(guest, previous, session)
    result = web_auth.start_session(db, request, response, guest, participant_id=member.id)
    if web_auth.valid_secret(previous):
        ws_manager.invalidate_web_sessions({web_auth.digest(previous)})
    return result


@router.post("/admissions/{request_id}/ws-ticket", dependencies=[Depends(no_store)])
async def issue_admission_ticket(
    request_id: str, request: Request, key: Optional[str] = Header(default=None, alias="X-Admission-Key"),
    db: Session = Depends(get_db),
):
    await admissions.admission_resume_limit(request)
    join_request = admissions.get_request(db, request_id)
    admissions.require_request_owner(join_request, None, key)
    if admissions.request_state(join_request) != "pending":
        raise admissions.error(409, "La demande a déjà été traitée.", "ADMISSION_DECIDED")
    return web_auth.issue_ticket(db, "admission", admission_id=request_id)


@router.get("/{barathon_id}/admissions", response_model=list[QueueEntry], dependencies=[Depends(no_store)])
def list_admissions(
    barathon_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)
    admissions.require_manager(db, barathon, user)
    query = select(BarathonJoinRequest, User.username).outerjoin(
        User, User.id == BarathonJoinRequest.requester_id,
    ).where(
        BarathonJoinRequest.barathon_id == barathon.id, BarathonJoinRequest.status == "pending",
        BarathonJoinRequest.expires_at > utc_now(),
    ).order_by(BarathonJoinRequest.created_at, BarathonJoinRequest.id).limit(admissions.MAX_PENDING)
    return [
        QueueEntry(
            id=row.id, username=row.guest_name or username,
            created_at=row.created_at.replace(tzinfo=timezone.utc),
            expires_at=row.expires_at.replace(tzinfo=timezone.utc),
        ) for row, username in db.execute(query)
    ]


@router.post("/{barathon_id}/admissions/{request_id}/decision", response_model=AdmissionState, response_model_exclude_none=True, dependencies=[Depends(no_store)])
async def decide_admission(
    barathon_id: int, request_id: str, payload: Decision,
    db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)
    admissions.require_manager(db, barathon, user)
    join_request = admissions.get_request(db, request_id)
    if join_request.barathon_id != barathon.id:
        raise admissions.error(404, "Demande introuvable.")
    outcome = "approved" if payload.decision == "approve" else "rejected"
    state = admissions.request_state(join_request)
    if state == outcome:
        return state_of(join_request)
    if state != "pending" or barathon.invitation_mode == "closed" or barathon.status not in admissions.JOINABLE:
        raise admissions.error(409, "La demande ne peut plus être traitée.", "ADMISSION_DECIDED")
    member = None
    if outcome == "approved":
        member = admissions.approve_request(db, barathon, join_request, actor_id=user.id)
    else:
        admissions.settle_request(join_request, "rejected", actor_id=user.id)
    db.commit()
    await websocket_service.notify_admission_request(db, join_request)
    if member is not None:
        await websocket_service.notify_admitted_member(db, member)
    return state_of(join_request)


def check_revision(barathon, revision: int) -> None:
    if revision != barathon.invitation_revision:
        raise admissions.error(409, "L’invitation a changé.", "INVITATION_REVISION_CONFLICT")


def invitation_settings(barathon) -> dict:
    return {"mode": barathon.invitation_mode, "revision": barathon.invitation_revision, "join_code": barathon.join_code}


@router.get("/{barathon_id}/invitation", dependencies=[Depends(no_store)])
def get_invitation(
    barathon_id: int, db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)
    admissions.require_creator(barathon, user)
    return invitation_settings(barathon)


@router.patch("/{barathon_id}/invitation", dependencies=[Depends(no_store)])
async def update_invitation(
    barathon_id: int, payload: InvitationUpdate, db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)
    admissions.require_creator(barathon, user)
    admissions.require_joinable(barathon)
    if payload.mode == barathon.invitation_mode:
        return invitation_settings(barathon)
    check_revision(barathon, payload.revision)
    barathon.invitation_mode = payload.mode
    barathon.invitation_revision += 1
    cancelled = admissions.cancel_pending(db, barathon.id) if payload.mode == "closed" else []
    db.commit()
    await websocket_service.notify_admissions_changed(db, barathon.id, cancelled)
    return invitation_settings(barathon)


@router.post("/{barathon_id}/invitation/rotate-code", dependencies=[Depends(no_store)])
async def rotate_code(
    barathon_id: int, payload: InvitationRevision, db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)
    admissions.require_creator(barathon, user)
    admissions.require_joinable(barathon)
    check_revision(barathon, payload.revision)
    barathon.join_code = admissions.allocate_join_code(db)
    barathon.invitation_revision += 1
    cancelled = admissions.cancel_pending(db, barathon.id)
    db.commit()
    await websocket_service.notify_admissions_changed(db, barathon.id, cancelled)
    return invitation_settings(barathon)


@router.patch("/{barathon_id}/participants/{user_id}/role", dependencies=[Depends(no_store)])
async def update_delegation(
    barathon_id: int, user_id: int, payload: DelegationUpdate,
    db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    barathon = admissions.lock_barathon(db, barathon_id)
    admissions.require_creator(barathon, user)
    admissions.require_joinable(barathon)
    member = admissions.find_member(db, barathon.id, user_id)
    if member is None:
        raise admissions.error(404, "Participant introuvable.")
    if user_id == barathon.created_by_user_id or (payload.role == "co_host" and member.user.is_guest):
        raise admissions.error(403, "Ce rôle ne peut pas être modifié.")
    if member.role != payload.role:
        member.role = payload.role
        db.commit()
        websocket_service.notify_delegation_changed(barathon_id, user_id)
    return {"user_id": user_id, "role": payload.role}
