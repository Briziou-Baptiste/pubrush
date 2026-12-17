from datetime import datetime, timezone
import logging
import time
from fastapi import APIRouter, Depends, WebSocket
from sqlalchemy.orm import Session
from app.db import get_db
from app.models import BarathonJoinRequest
from app.services import web_auth
from app.services.admission_service import request_state
from fastapi.websockets import WebSocketDisconnect
from app.websocket.auth import authenticate_websocket
from app.websocket.manager import location_clock_ms
from app.websocket.registry import ws_manager
from app.services.barathon_service import get_barathon_participant_info

logger = logging.getLogger(__name__)
router = APIRouter()

def _web_socket_options(session):
    if session is None:
        return {}
    return {
        "session_digest": session.digest, "expires_at": session.expires_at,
        "subprotocol": web_auth.WS_PROTOCOL,
    }


@router.websocket("/ws/me")
async def ws_me(websocket: WebSocket):
    logger.debug("[WS][ROUTE] /ws/me connection attempt")

    user, session = await authenticate_websocket(websocket, "me")
    if user is None:
        await websocket.close(code=1008)
        return

    logger.debug("[WS][ROUTE] authenticated user_id=%s", user.id)

    try:
        await ws_manager.connect_user(user.id, websocket, **_web_socket_options(session))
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
    user, session = await authenticate_websocket(websocket, f"barathon:{barathon_id}")
    if user is None:
        await websocket.close(code=1008)
        return

    b_status, allowed = await get_barathon_participant_info(barathon_id=barathon_id, user_id=user.id)
    if not allowed or b_status is None:
        await websocket.close(code=1008)
        return

    if b_status in ("completed", "stopped", "failed"):
        await websocket.close(code=1008)
        return

    try:
        await ws_manager.connect_barathon(barathon_id, user.id, websocket, **_web_socket_options(session))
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


@router.websocket("/ws/admissions/{request_id}")
async def ws_admission(websocket: WebSocket, request_id: str, db: Session = Depends(get_db)):
    origins = websocket.headers.getlist("origin")
    allowed_origins = websocket.app.state.allowed_origins | {
        websocket.app.state.web_origin, websocket.app.state.native_ws_origin,
    }
    if origins and (len(origins) != 1 or origins[0] not in allowed_origins):
        await websocket.close(code=1008)
        return
    tickets = websocket.query_params.getlist("ticket")
    if len(tickets) != 1 or not web_auth.valid_secret(tickets[0]):
        await websocket.close(code=1008)
        return
    request = db.get(BarathonJoinRequest, request_id)
    if request is None or request.guest_name is None or request_state(request) != "pending":
        db.rollback()
        await websocket.close(code=1008)
        return
    expires_at = request.expires_at
    if not web_auth.consume_ticket(db, tickets[0], "admission", admission_id=request_id):
        await websocket.close(code=1008)
        return
    channel = f"admission:{request_id}"
    if len(ws_manager.user_connections.get(channel, ())) >= 2:
        await websocket.close(code=1013)
        return

    # Registration happens before the first yield in connect_user, including during accept.
    try:
        await ws_manager.connect_user(channel, websocket, expires_at=expires_at)
        while True:
            data = await ws_manager.receive(websocket)
            if isinstance(data, dict) and data.get("type") == "PING":
                ping_id = data.get("ping_id")
                if ping_id is None or isinstance(ping_id, str) and len(ping_id) <= 64:
                    _pong(websocket, data, room=False)
    except WebSocketDisconnect:
        pass
    finally:
        await ws_manager.disconnected(websocket)
