from typing import Optional

from fastapi import HTTPException, WebSocket

from app.api.deps.auth import resolve_authenticated_user
from app.db import SessionLocal
from app.models import User, WebSession
from app.services import web_auth


async def authenticate_websocket(websocket: WebSocket, target: str) -> tuple[Optional[User], Optional[WebSession]]:
    origins = websocket.headers.getlist("origin")
    protocols = websocket.scope.get("subprotocols", [])
    session_secret = websocket.cookies.get(web_auth.COOKIE_NAME)
    with SessionLocal() as db:
        if session_secret is not None or protocols:
            if (
                origins != [websocket.app.state.web_origin]
                or "token" in websocket.query_params
                or len(protocols) != 2
                or protocols[0] != web_auth.WS_PROTOCOL
                or not protocols[1].startswith(web_auth.WS_TICKET_PREFIX)
            ):
                return None, None
            session = web_auth.find_session(db, session_secret)
            if session is None:
                return None, None
            user = db.get(User, session.user_id)
            ticket = protocols[1][len(web_auth.WS_TICKET_PREFIX):]
            if user is None or not user.is_active:
                return None, None
            db.expunge(session)
            db.expunge(user)
            if not web_auth.consume_ticket(db, ticket, target, session_digest=session.digest):
                return None, None
            return user, session

        # React Native can send the origin derived from the native endpoint itself.
        # Browsers on pubrush.com use the cookie + ticket path above.
        if origins and origins != [websocket.app.state.native_ws_origin]:
            return None, None
        tokens = websocket.query_params.getlist("token")
        if len(tokens) != 1 or len(tokens[0]) > 4096:
            return None, None
        try:
            return resolve_authenticated_user(db, tokens[0]), None
        except HTTPException:
            return None, None
