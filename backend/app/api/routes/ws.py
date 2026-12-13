from datetime import datetime, timezone
import logging
import time
from fastapi import APIRouter, WebSocket
from fastapi.websockets import WebSocketDisconnect
from app.websocket.auth import authenticate_websocket
from app.websocket.manager import location_clock_ms
from app.websocket.registry import ws_manager
from app.services.barathon_service import get_barathon_participant_info

logger = logging.getLogger(__name__)
router = APIRouter()

@router.websocket("/ws/me")
async def ws_me(websocket: WebSocket):
    logger.debug("[WS][ROUTE] /ws/me connection attempt")

    user = await authenticate_websocket(websocket)
    if not user:
        logger.debug("[WS][ROUTE] authentication failed")
        return

    logger.debug("[WS][ROUTE] authenticated user_id=%s", user.id)

    try:
        await ws_manager.connect_user(user.id, websocket)
        while True:
            data = await ws_manager.receive(websocket)
            if data.get("type") == "PING":
                _pong(websocket, data, room=False)
    except WebSocketDisconnect:
        pass
    finally:
        await ws_manager.disconnected(websocket)


def _pong(websocket, data, room):
    payload = {"type": "PONG"}
    if data.get("ping_id") is not None:
        payload.update(ping_id=data["ping_id"], server_time=datetime.now(timezone.utc).isoformat())
        if room:
            payload["server_mono_ms"] = location_clock_ms()
    ws_manager.enqueue(websocket, payload)


@router.websocket("/ws/barathons/{barathon_id}")
async def ws_barathon(websocket: WebSocket, barathon_id: int):
    user = await authenticate_websocket(websocket)
    if not user:
        return

    b_status, allowed = await get_barathon_participant_info(barathon_id=barathon_id, user_id=user.id)
    if not allowed or b_status is None:
        await websocket.close(code=1008)
        return

    if b_status in ("completed", "stopped", "failed"):
        await websocket.close(code=1008)
        return

    try:
        await ws_manager.connect_barathon(barathon_id, user.id, websocket)
        if b_status == "started":
            locations = ws_manager.get_barathon_locations(barathon_id)
            if locations:
                ws_manager.enqueue(websocket, {
                    "type": "FRIENDS_LOCATIONS_SNAPSHOT",
                    "barathon_id": barathon_id,
                    "server_time": datetime.now(timezone.utc).isoformat(),
                    "payload": {"locations": locations},
                })

        while True:
            data = await ws_manager.receive(websocket)
            msg_type = data.get("type")
            if msg_type == "PING":
                _pong(websocket, data, room=True)
            elif msg_type == "UPDATE_LOCATION":
                # Strict privacy check: only accept and broadcast location if barathon is active ('started')
                curr_status, still_allowed = await get_barathon_participant_info(barathon_id=barathon_id, user_id=user.id)
                if not ws_manager.active(websocket):
                    return
                if not still_allowed or curr_status != "started":
                    continue

                lat = data.get("latitude")
                lng = data.get("longitude")
                if lat is not None and lng is not None:
                    try:
                        flat = float(lat)
                        flng = float(lng)
                        if not (-90.0 <= flat <= 90.0 and -180.0 <= flng <= 180.0):
                            continue
                    except (ValueError, TypeError):
                        continue

                    recorded_at = time.time()
                    updated_at_iso = datetime.fromtimestamp(
                        recorded_at, tz=timezone.utc
                    ).isoformat()
                    loc_payload = {
                        "user_id": user.id,
                        "username": user.username,
                        "latitude": flat,
                        "longitude": flng,
                        "is_guest": getattr(user, "is_guest", False),
                        "age_seconds": 0.0,
                        "updated_at": updated_at_iso,
                    }
                    loc_payload = ws_manager.set_user_location(
                        barathon_id, user.id, loc_payload, recorded_at=recorded_at
                    )
                    event = {
                        "type": "FRIEND_LOCATION_UPDATE",
                        "barathon_id": barathon_id,
                        "server_time": updated_at_iso,
                        "payload": loc_payload,
                    }
                    await ws_manager.broadcast_to_barathon(barathon_id, event)
    except WebSocketDisconnect:
        pass
    finally:
        await ws_manager.disconnected(websocket)
