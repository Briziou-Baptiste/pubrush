from contextlib import asynccontextmanager
import asyncio
import logging
import os
from fastapi import FastAPI
from sqlalchemy import select
from starlette.concurrency import run_in_threadpool

logger = logging.getLogger(__name__)

from app import db as database
from app.models import User, WebSession, utc_now
from app.services.barathon_service import barathon_status_watcher
from app.services.photo_purge import photo_purge_watcher, reconcile_photo_storage
from app.websocket.registry import ws_manager


async def location_expiry_watcher(interval_seconds: int = 15, max_age_seconds: float = 60.0):
    """
    Tâche de fond proactive : purge les positions GPS en RAM expirées (> 60s)
    et diffuse FRIEND_LOCATION_EXPIRED aux salons barathons concernés.
    """
    logger.info("Démarrage du watcher d'expiration GPS (interval=%ss, TTL=%ss)", interval_seconds, max_age_seconds)
    while True:
        try:
            expired_by_barathon = ws_manager.purge_expired_locations(max_age_seconds=max_age_seconds)
            expired_broadcasts = [
                (
                    barathon_id,
                    {
                        "type": "FRIEND_LOCATION_EXPIRED",
                        "barathon_id": barathon_id,
                        "payload": {"user_id": uid},
                    },
                )
                for barathon_id, expired_user_ids in expired_by_barathon.items()
                for uid in expired_user_ids
            ]
            if expired_broadcasts:
                await ws_manager.broadcast_many_to_barathons(expired_broadcasts)
        except asyncio.CancelledError:
            break
        except Exception as exc:
            logger.warning("Erreur dans le watcher d'expiration GPS: %s", exc)

        await asyncio.sleep(interval_seconds)


def live_web_sessions(digests: set[str]) -> set[str]:
    with database.SessionLocal() as db:
        return set(db.scalars(select(WebSession.digest).join(User, User.id == WebSession.user_id).where(
            User.is_active.is_(True), WebSession.digest.in_(digests), WebSession.expires_at > utc_now(),
        )))


async def revalidate_web_sessions():
    digests = ws_manager.active_web_sessions()
    if not digests:
        return
    try:
        valid = await run_in_threadpool(live_web_sessions, digests)
    except Exception:
        logger.warning("Échec du contrôle des sessions WebSocket.")
        valid = set()
    ws_manager.invalidate_web_sessions(digests - valid)


async def web_session_watcher():
    while True:
        await asyncio.sleep(5)
        await revalidate_web_sessions()


async def places_cache_purge_watcher(interval_seconds: int = 60):
    """Purge périodiquement les entrées expirées des caches géographiques sans attendre de lecture."""
    from app.api.routes.bars import purge_all_places_caches

    while True:
        try:
            await asyncio.sleep(interval_seconds)
            purge_all_places_caches()
        except asyncio.CancelledError:
            break
        except Exception:
            logger.warning("Échec de la purge périodique des caches géographiques.")


@asynccontextmanager
async def lifespan(app: FastAPI):
    if os.getenv("TESTING", "").lower() == "true":
        yield
        return

    # Réconciliation initiale du stockage photo
    try:
        from app.db import SessionLocal
        with SessionLocal() as db:
            reconcile_photo_storage(db)
    except Exception as exc:
        logger.warning("Échec de la réconciliation initiale du stockage photo: %s", exc)

    status_task = asyncio.create_task(barathon_status_watcher())
    expiry_task = asyncio.create_task(location_expiry_watcher())
    photo_purge_task = asyncio.create_task(photo_purge_watcher())
    web_session_task = asyncio.create_task(web_session_watcher())
    places_cache_task = asyncio.create_task(places_cache_purge_watcher())
    try:
        yield
    finally:
        await ws_manager.shutdown()
        status_task.cancel()
        expiry_task.cancel()
        photo_purge_task.cancel()
        web_session_task.cancel()
        places_cache_task.cancel()
        for t in (status_task, expiry_task, photo_purge_task, web_session_task, places_cache_task):
            try:
                await t
            except asyncio.CancelledError:
                pass
