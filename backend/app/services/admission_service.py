"""Admission policy shared by legacy joins, management and the waiting room."""

import hashlib
import os
import re
import secrets
from datetime import timedelta
from typing import Optional
from uuid import uuid4

from fastapi import HTTPException
from sqlalchemy import case, delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.rate_limiter import InMemoryRateLimiter
from app.models import AppUsageLog, Barathon, BarathonJoinRequest, BarathonParticipant, PhotoSecureGuest, User, utc_now
from app.security import create_access_token, hash_password

JOINABLE = ("planned", "started")
REQUEST_TTL = timedelta(hours=24)
REQUEST_RETENTION = timedelta(days=7)
MAX_PENDING = 30
MAX_MAINTENANCE_BATCH = 100
NO_STORE = {"Cache-Control": "no-store"}
KEY_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")
invite_lookup_limit = InMemoryRateLimiter(40, 60, max_identifiers=2_000)
admission_submit_limit = InMemoryRateLimiter(20, 60, max_identifiers=2_000)
admission_resume_limit = InMemoryRateLimiter(40, 60, max_identifiers=2_000)


def error(code: int, message: str, reason: Optional[str] = None) -> HTTPException:
    headers = NO_STORE | ({"X-Error-Code": reason} if reason else {})
    return HTTPException(code, message, headers=headers)


def default_invitation_mode() -> str:
    if os.getenv("PUBRUSH_MANUAL_APPROVAL_DEFAULT", "").lower() == "true":
        return "manual_approval"
    return "open_code"


def lock_barathon(db: Session, barathon_id: int) -> Barathon:
    barathon = db.scalar(
        select(Barathon).where(Barathon.id == barathon_id).with_for_update().execution_options(populate_existing=True)
    )
    if barathon is None:
        raise error(404, "Barathon introuvable.")
    return barathon


def find_by_code(db: Session, code: str, *, lock: bool = False) -> Barathon:
    clean = code.strip().upper()
    query = select(Barathon).where(Barathon.join_code == clean)
    if lock:
        query = query.with_for_update()
    barathon = db.scalar(query.execution_options(populate_existing=True))
    if barathon is None or barathon.invitation_mode == "closed":
        raise error(404, "Invitation introuvable.", "INVITATION_UNAVAILABLE")
    return barathon


def require_joinable(barathon: Barathon) -> None:
    if barathon.status not in JOINABLE:
        raise error(404, "Invitation introuvable.", "INVITATION_UNAVAILABLE")


def require_legacy_open(barathon: Barathon) -> None:
    if barathon.invitation_mode != "open_code":
        require_joinable(barathon)
        raise error(409, "Cette invitation nécessite une version compatible.", "APPROVAL_REQUIRED")


def allocate_join_code(db: Session) -> str:
    alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"
    for _ in range(10):
        code = "RUSH-" + "".join(secrets.choice(alphabet) for _ in range(7))
        if db.scalar(select(Barathon.id).where(Barathon.join_code == code)) is None:
            return code
    raise error(503, "Création du code indisponible, réessayez.")


def find_member(db: Session, barathon_id: int, user_id: int) -> Optional[BarathonParticipant]:
    return db.scalar(
        select(BarathonParticipant)
        .where(BarathonParticipant.barathon_id == barathon_id, BarathonParticipant.user_id == user_id)
        .execution_options(populate_existing=True)
    )


def is_member(db: Session, barathon: Barathon, user_id: int) -> bool:
    return barathon.created_by_user_id == user_id or find_member(db, barathon.id, user_id) is not None


def is_co_host(db: Session, barathon: Barathon, user: User) -> bool:
    if user.is_guest:
        return False
    member = find_member(db, barathon.id, user.id)
    return member is not None and member.role == "co_host"


def require_manager(db: Session, barathon: Barathon, user: User) -> None:
    if barathon.created_by_user_id != user.id and not is_co_host(db, barathon, user):
        raise error(403, "Accès interdit.")


def require_creator(barathon: Barathon, user: User) -> None:
    if barathon.created_by_user_id != user.id:
        raise error(403, "Action réservée au créateur.")


def add_member(db: Session, barathon_id: int, user_id: int) -> BarathonParticipant:
    member = BarathonParticipant(barathon_id=barathon_id, user_id=user_id, role="participant")
    db.add(member)
    db.flush()
    return member


def create_guest_member(db: Session, barathon_id: int, username: str) -> tuple[User, BarathonParticipant]:
    password_hash = hash_password(secrets.token_urlsafe(24))
    for attempt in range(5):
        suffix = "" if attempt == 0 else "_" + uuid4().hex[:8]
        name = username + suffix
        if db.scalar(select(User.id).where(func.lower(User.username) == name.lower())) is not None:
            continue
        guest = User(
            email=f"guest_{uuid4().hex}@guest.pubrush.internal", username=name,
            password_hash=password_hash, is_guest=True, is_admin=False,
        )
        try:
            # Username uniqueness spans barathons, while the parent lock does not.
            with db.begin_nested():
                db.add(guest)
                db.flush()
        except IntegrityError:
            continue
        member = add_member(db, barathon_id, guest.id)
        db.add(PhotoSecureGuest(user_id=guest.id, barathon_id=barathon_id))
        db.add(AppUsageLog(user_id=guest.id, action=f"guest_join:{barathon_id}"))
        return guest, member
    raise error(409, "Ce pseudo est indisponible.", "GUEST_USERNAME_TAKEN")


def guest_token(user: User) -> str:
    return create_access_token({
        "sub": str(user.id), "email": user.email, "username": user.username,
        "is_admin": False, "is_guest": True,
    })


def key_digest(key: Optional[str]) -> str:
    if key is None or not KEY_PATTERN.fullmatch(key):
        raise error(400, "Clé d’admission invalide.", "INVALID_ADMISSION_KEY")
    return hashlib.sha256(key.encode("ascii")).hexdigest()


def require_request_owner(request: BarathonJoinRequest, user: Optional[User], key: Optional[str]) -> None:
    if request.guest_name is not None:
        if user is None and key and KEY_PATTERN.fullmatch(key):
            if secrets.compare_digest(request.key_digest, key_digest(key)):
                return
    elif user is not None and request.requester_id == user.id:
        return
    raise error(404, "Demande introuvable.")


def request_state(request: BarathonJoinRequest, now=None) -> str:
    if request.status == "approved" and request.participant_id is None:
        return "cancelled"
    if request.status == "pending" and request.expires_at <= (now or utc_now()):
        return "cancelled"
    return request.status


def get_request(db: Session, request_id: str) -> BarathonJoinRequest:
    request = db.get(BarathonJoinRequest, request_id, populate_existing=True)
    if request is None:
        raise error(404, "Demande introuvable.")
    return request


def settle_request(
    request: BarathonJoinRequest, status: str, *, actor_id: Optional[int] = None,
    member: Optional[BarathonParticipant] = None, now=None,
) -> None:
    request.status = status
    request.decided_at = now or utc_now()
    request.decided_by_id = actor_id
    if member is not None:
        request.requester_id = member.user_id
        request.participant_id = member.id


def approve_request(
    db: Session, barathon: Barathon, request: BarathonJoinRequest, actor_id: Optional[int] = None,
) -> BarathonParticipant:
    if request.guest_name is not None:
        _, member = create_guest_member(db, barathon.id, request.guest_name)
    else:
        member = find_member(db, barathon.id, request.requester_id)
        if member is None:
            member = add_member(db, barathon.id, request.requester_id)
    settle_request(request, "approved", actor_id=actor_id, member=member)
    return member


def pending_queue(barathon_id: int):
    return select(BarathonJoinRequest).where(
        BarathonJoinRequest.barathon_id == barathon_id, BarathonJoinRequest.status == "pending",
    )


def cancel_pending(db: Session, barathon_id: int, *, expired_only: bool = False) -> list:
    now = utc_now()
    query = update(BarathonJoinRequest).where(
        BarathonJoinRequest.barathon_id == barathon_id, BarathonJoinRequest.status == "pending",
    )
    if expired_only:
        query = query.where(BarathonJoinRequest.expires_at <= now)
    decided_at = case((BarathonJoinRequest.expires_at <= now, BarathonJoinRequest.expires_at), else_=now)
    return list(db.execute(query.values(status="cancelled", decided_at=decided_at).returning(
        BarathonJoinRequest.id, BarathonJoinRequest.requester_id, BarathonJoinRequest.guest_name,
    )))


def accept_direct_request(db: Session, member: BarathonParticipant, actor_id: int) -> Optional[str]:
    request = db.scalar(pending_queue(member.barathon_id).where(
        BarathonJoinRequest.requester_id == member.user_id, BarathonJoinRequest.expires_at > utc_now(),
    ))
    if request is None:
        return None
    settle_request(request, "approved", actor_id=actor_id, member=member)
    return request.id


def prune_requests(db: Session) -> None:
    expired_ids = select(BarathonJoinRequest.id).where(
        BarathonJoinRequest.decided_at < utc_now() - REQUEST_RETENTION,
    ).order_by(BarathonJoinRequest.decided_at).limit(MAX_MAINTENANCE_BATCH)
    db.execute(delete(BarathonJoinRequest).where(BarathonJoinRequest.id.in_(expired_ids)))
