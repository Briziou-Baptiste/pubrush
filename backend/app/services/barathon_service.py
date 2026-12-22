import asyncio
import logging
from datetime import timedelta
from typing import Optional

from sqlalchemy import select

from app.db import SessionLocal
from app.models import Barathon, BarathonJoinRequest, User, utc_now
from app.services import admission_service as admissions, web_auth
from app.services.websocket_service import websocket_service
from app.websocket.registry import ws_manager

logger = logging.getLogger(__name__)


async def maintain_barathons() -> None:
    with SessionLocal() as db:
        now = utc_now()
        expired_plans = list(db.scalars(
            select(Barathon)
            .where(
                Barathon.status == "planned", Barathon.has_started.is_(False),
                Barathon.start_datetime <= now - timedelta(minutes=15),
            )
            .order_by(Barathon.id).limit(admissions.MAX_MAINTENANCE_BATCH)
            .with_for_update(skip_locked=True)
        ))
        changes = {}
        for barathon in expired_plans:
            barathon.status = "failed"
            barathon.ended_at = now
            changes[barathon.id] = admissions.cancel_pending(db, barathon.id)
        db.commit()
        for barathon_id in changes:
            ws_manager.invalidate_barathon_connections(barathon_id, reason="Barathon failed")

        expired_request_parents = select(BarathonJoinRequest.barathon_id).where(
            BarathonJoinRequest.status == "pending", BarathonJoinRequest.expires_at <= now,
        )
        barathon_ids = list(db.scalars(
            select(Barathon.id).where(Barathon.id.in_(expired_request_parents))
            .order_by(Barathon.id).limit(admissions.MAX_MAINTENANCE_BATCH)
            .with_for_update(skip_locked=True)
        ))
        for barathon_id in barathon_ids:
            cancelled = admissions.cancel_pending(db, barathon_id, expired_only=True)
            if cancelled:
                changes.setdefault(barathon_id, []).extend(cancelled)
        admissions.prune_requests(db)
        web_auth.prune_expired(db)

        for barathon_id, cancelled in changes.items():
            await websocket_service.notify_admissions_changed(db, barathon_id, cancelled)
        if expired_plans:
            logger.info("Barathons passés en failed: %s", [barathon.id for barathon in expired_plans])


async def barathon_status_watcher():
    # The first run heads straight to SQL in production; tests may override SessionLocal.
    while True:
        try:
            await maintain_barathons()
        except Exception as exc:
            logger.exception("Erreur dans le watcher des barathons: %s", exc)
        await asyncio.sleep(60)


async def get_barathon_participant_info(barathon_id: int, user_id: int) -> tuple[Optional[str], bool]:
    """Return the lifecycle status and whether the caller is currently admitted."""
    with SessionLocal() as db:
        barathon = db.get(Barathon, barathon_id)
        if barathon is None:
            return None, False
        user = db.get(User, user_id)
        return barathon.status, bool(user and user.is_active and admissions.is_member(db, barathon, user_id))


async def is_user_participant(barathon_id: int, user_id: int) -> bool:
    _, allowed = await get_barathon_participant_info(barathon_id=barathon_id, user_id=user_id)
    return allowed
