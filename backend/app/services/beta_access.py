"""Private beta registration, separate from barathon admission credentials."""
import os
import secrets
from datetime import timedelta
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.models import BetaInvitation, User, utc_now
from app.services import web_auth

PREFIX = "beta_"


def invite_only() -> bool:
    default = "true" if os.getenv("ENVIRONMENT", "").lower() == "production" else "false"
    value = os.getenv("BETA_INVITE_ONLY", default).strip().lower()
    if value not in {"true", "false"}:
        raise RuntimeError("BETA_INVITE_ONLY must be true or false")
    return value == "true"


def invalid_invitation() -> HTTPException:
    return HTTPException(403, "Un code d’invitation bêta valide est nécessaire.",
                         headers={"X-Error-Code": "BETA_INVITE_REQUIRED"})


def create_invitation(db: Session, hours: int) -> tuple[BetaInvitation, str]:
    code = PREFIX + secrets.token_urlsafe(32)
    invitation = BetaInvitation(code_digest=web_auth.digest(code), expires_at=utc_now() + timedelta(hours=hours))
    db.add(invitation)
    db.commit()
    db.refresh(invitation)
    return invitation, code


def find_invitation(db: Session, code: Optional[str]) -> BetaInvitation:
    if not code or not code.startswith(PREFIX) or not web_auth.valid_secret(code[len(PREFIX):]):
        raise invalid_invitation()
    digest = web_auth.digest(code)
    invitation = db.scalar(select(BetaInvitation).where(BetaInvitation.code_digest == digest).with_for_update())
    if (invitation is None or not secrets.compare_digest(invitation.code_digest, digest)
            or invitation.used_at is not None or invitation.revoked_at is not None
            or invitation.expires_at <= utc_now()):
        raise invalid_invitation()
    return invitation


def consume_invitation(db: Session, invitation: BetaInvitation, user: User) -> None:
    # The predicate is rechecked by PostgreSQL under the write lock. The user and
    # consumption are committed together; concurrent losers leave no account behind.
    now = utc_now()
    consumed = db.scalar(update(BetaInvitation).where(
        BetaInvitation.id == invitation.id, BetaInvitation.used_at.is_(None),
        BetaInvitation.revoked_at.is_(None), BetaInvitation.expires_at > now,
    ).values(used_at=now, user_id=user.id).returning(BetaInvitation.id))
    if consumed is None:
        raise invalid_invitation()


def revoke_invitation(db: Session, invitation_id: int) -> BetaInvitation:
    invitation = db.scalar(select(BetaInvitation).where(BetaInvitation.id == invitation_id).with_for_update())
    if invitation is None:
        raise HTTPException(404, "Invitation introuvable.")
    if invitation.revoked_at is None:
        invitation.revoked_at = utc_now()
    db.commit()
    db.refresh(invitation)
    return invitation


def revoke_member(db: Session, user_id: int) -> None:
    user = db.scalar(select(User).where(User.id == user_id).with_for_update())
    if user is None:
        raise HTTPException(404, "Utilisateur introuvable.")
    if user.is_admin or user.is_guest:
        raise HTTPException(403, "Cette action est réservée aux comptes membres non administrateurs.")
    user.is_active = False
    web_auth.revoke_user_sessions(db, user.id)
    db.commit()
