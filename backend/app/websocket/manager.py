import asyncio
from datetime import datetime, timezone
import math
import time
from collections import defaultdict, deque
from asyncio import sleep as yield_loop
from starlette.websockets import WebSocketState, WebSocketDisconnect
from typing import Optional, Union
from fastapi import WebSocket

from app.models import utc_now


def location_clock_ms() -> float:
    # Linux CLOCK_BOOTTIME keeps counting through host suspend and ignores wall-clock steps.
    if hasattr(time, "CLOCK_BOOTTIME"):
        return time.clock_gettime(time.CLOCK_BOOTTIME) * 1000
    return time.monotonic() * 1000


class _Peer:
    """One event-loop owner, from admission through the end of the close handshake."""

    def __init__(self, ws, user_id, room):
        self.ws = ws
        self.user_id = user_id
        self.room = room
        self.pending = deque()
        self.ready = asyncio.Event()
        self.active = True
        self.writer = None
        self.reader = None
        self.sending = None
        self.sending_barathon_id = None
        self.close = None
        self.session_digest = None
        self.auth_deadline = None


class WSManager:
    MAX_PEERS = 1024
    MAX_PENDING = 64
    CLOSE_TIMEOUT_SECONDS = 0.5
    DEFAULT_SEND_TIMEOUT_SECONDS = 2.0

    def __init__(self):
        self.user_connections: dict[Union[int, str], set[WebSocket]] = defaultdict(set)
        self.barathon_connections: dict[int, set[WebSocket]] = defaultdict(set)
        self.barathon_user_sockets: dict[int, dict[int, set[WebSocket]]] = defaultdict(lambda: defaultdict(set))
        self.socket_barathon_user: dict[WebSocket, tuple[int, int]] = {}
        self.barathon_locations: dict[int, dict[int, dict]] = defaultdict(dict)
        self.barathon_location_timestamps: dict[int, dict[int, float]] = defaultdict(dict)
        self._peers: dict[WebSocket, _Peer] = {}

    def set_user_location(
        self,
        barathon_id: int,
        user_id: int,
        location_data: dict,
        recorded_at: Optional[float] = None,
    ) -> dict:
        wall_ts = recorded_at if recorded_at is not None else time.time()
        mono_ts = location_clock_ms()
        location = {**location_data, "recorded_at_server_mono_ms": mono_ts}
        self.barathon_locations[barathon_id][user_id] = location
        self.barathon_location_timestamps[barathon_id][user_id] = wall_ts
        return location

    @staticmethod
    def _effective_age_seconds(loc: dict, wall_ts: float, wall_now: float, mono_now_ms: float) -> float:
        wall_age = max(0.0, wall_now - wall_ts)
        mono_ts = loc.get("recorded_at_server_mono_ms")
        if mono_ts is None:
            return wall_age
        return max(wall_age, (mono_now_ms - mono_ts) / 1000)

    def get_barathon_locations(self, barathon_id: int, max_age_seconds: float = 60.0) -> list[dict]:
        wall_now = time.time()
        mono_now_ms = location_clock_ms()
        locations = self.barathon_locations.get(barathon_id, {})
        timestamps = self.barathon_location_timestamps.get(barathon_id, {})
        valid_locations = []
        expired_users = []

        for uid, loc in list(locations.items()):
            ts = timestamps.get(uid, 0.0)
            age_seconds = self._effective_age_seconds(loc, ts, wall_now, mono_now_ms)
            if age_seconds < max_age_seconds:
                enriched = dict(loc)
                # Conservative ceiling to 0.1s so reported age never under-estimates elapsed TTL
                enriched["age_seconds"] = math.ceil(age_seconds * 10.0) / 10.0
                enriched["updated_at"] = datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()
                valid_locations.append(enriched)
            else:
                expired_users.append(uid)

        for uid in expired_users:
            locations.pop(uid, None)
            timestamps.pop(uid, None)

        return valid_locations

    def purge_expired_locations(self, max_age_seconds: float = 60.0) -> dict[int, list[int]]:
        """
        Proactively purges expired locations across all barathons and returns
        a mapping of barathon_id -> list of expired user_ids.
        """
        wall_now = time.time()
        mono_now_ms = location_clock_ms()
        expired_by_barathon: dict[int, list[int]] = defaultdict(list)

        for barathon_id in list(self.barathon_locations.keys()):
            locations = self.barathon_locations.get(barathon_id, {})
            timestamps = self.barathon_location_timestamps.get(barathon_id, {})
            expired_users = []

            for uid, loc in locations.items():
                ts = timestamps.get(uid, 0.0)
                if self._effective_age_seconds(loc, ts, wall_now, mono_now_ms) >= max_age_seconds:
                    expired_users.append(uid)

            for uid in expired_users:
                locations.pop(uid, None)
                timestamps.pop(uid, None)
                expired_by_barathon[barathon_id].append(uid)

            if not locations:
                self.barathon_locations.pop(barathon_id, None)
                self.barathon_location_timestamps.pop(barathon_id, None)

        return dict(expired_by_barathon)

    def clear_user_location(self, barathon_id: int, user_id: int):
        if barathon_id in self.barathon_locations:
            self.barathon_locations[barathon_id].pop(user_id, None)
        if barathon_id in self.barathon_location_timestamps:
            self.barathon_location_timestamps[barathon_id].pop(user_id, None)

    def clear_user_all_locations(self, user_id: int):
        for barathon_id in list(self.barathon_locations.keys()):
            self.clear_user_location(barathon_id, user_id)

    def clear_barathon_locations(self, barathon_id: int):
        self.barathon_locations.pop(barathon_id, None)
        self.barathon_location_timestamps.pop(barathon_id, None)

    async def connect_user(self, user_id: Union[int, str], websocket: WebSocket, **auth):
        await self._connect(websocket, user_id, None, **auth)

    async def connect_barathon(
        self, barathon_id: int, websocket_or_user_id: Union[WebSocket, int],
        maybe_websocket: Optional[WebSocket] = None, **auth,
    ):
        if maybe_websocket is None:
            await self._connect(websocket_or_user_id, None, barathon_id, **auth)
        else:
            await self._connect(maybe_websocket, int(websocket_or_user_id), barathon_id, **auth)

    async def _connect(self, ws, user_id, room, *, session_digest=None, expires_at=None, subprotocol=None):
        lifetime = (expires_at - utc_now()).total_seconds() if expires_at is not None else None
        if lifetime is not None and lifetime <= 0:
            await ws.close(code=1008)
            raise WebSocketDisconnect(code=1008)
        # Reserve before accept yields. Revocation also sees handshakes in progress.
        if ws in self._peers:
            raise RuntimeError("Socket already registered")
        if len(self._peers) >= self.MAX_PEERS:
            await ws.close(code=1013)
            raise WebSocketDisconnect(code=1013)
        peer = self._peers[ws] = _Peer(ws, user_id, room)
        peer.session_digest = session_digest
        if lifetime is not None:
            peer.auth_deadline = asyncio.get_running_loop().call_later(
                lifetime, self._invalidate, peer, 1008, "Authentication expired",
            )
        if room is None:
            self.user_connections[user_id].add(ws)
        else:
            self.barathon_connections[room].add(ws)
            if user_id is not None:
                self.barathon_user_sockets[room][user_id].add(ws)
                self.socket_barathon_user[ws] = (room, user_id)
        try:
            if getattr(ws, "application_state", None) != WebSocketState.CONNECTED:
                if subprotocol is None:
                    await ws.accept()
                else:
                    await ws.accept(subprotocol=subprotocol)
        except BaseException:
            self._invalidate(peer)
            self._peers.pop(ws, None)
            raise
        peer.writer = asyncio.create_task(self._write(peer), name="pubrush-ws-writer")

    def active(self, ws):
        peer = self._peers.get(ws)
        return peer is not None and peer.active

    async def receive(self, ws):
        peer = self._peers.get(ws)
        if not peer or not peer.active:
            raise WebSocketDisconnect()
        peer.reader = asyncio.current_task()
        try:
            data = await ws.receive_json()
        except asyncio.CancelledError:
            if peer.active:
                raise
            raise WebSocketDisconnect() from None
        finally:
            peer.reader = None
        if not peer.active:
            raise WebSocketDisconnect()
        return data

    @staticmethod
    def _discard(index, key, ws):
        sockets = index.get(key)
        if sockets:
            sockets.discard(ws)
            if not sockets:
                index.pop(key)

    def _invalidate(self, peer, code=None, reason=""):
        if not peer.active:
            return
        peer.active = False
        if peer.auth_deadline is not None:
            peer.auth_deadline.cancel()
        ws, room, uid = peer.ws, peer.room, peer.user_id
        if room is None:
            self._discard(self.user_connections, uid, ws)
        else:
            self._discard(self.barathon_connections, room, ws)
            self.socket_barathon_user.pop(ws, None)
            users = self.barathon_user_sockets.get(room)
            if users:
                self._discard(users, uid, ws)
                if not users:
                    self.barathon_user_sockets.pop(room)

        peer.close = (code, reason) if code is not None else None
        if code == 1000:
            # Finish normal lifecycle notifications before closing a healthy room.
            peer.pending = deque(
                item for item in peer.pending
                if item[1].get("type") not in ("PONG", "FRIEND_LOCATION_UPDATE", "FRIENDS_LOCATIONS_SNAPSHOT")
            )
        else:
            peer.pending.clear()
        if peer.sending is not None and peer.writer is not asyncio.current_task():
            if code != 1000 or peer.sending in ("PONG", "FRIEND_LOCATION_UPDATE", "FRIENDS_LOCATIONS_SNAPSHOT"):
                peer.writer.cancel()
        peer.ready.set()

    async def disconnected(self, ws):
        peer = self._peers.get(ws)
        if peer:
            self._invalidate(peer)
            await asyncio.shield(peer.writer)

    async def _write(self, peer):
        # No per-message tasks. A send deadline revokes the peer, including its
        # receive path, before interrupting transport backpressure.
        loop = asyncio.get_running_loop()
        try:
            try:
                while peer.active or peer.pending:
                    if not peer.pending:
                        peer.ready.clear()
                        await peer.ready.wait()
                        continue
                    expires, message = peer.pending.popleft()
                    if loop.time() >= expires:
                        self._invalidate(peer, 1013, "Reconnect and resync")
                        break
                    peer.sending = message.get("type", "")
                    peer.sending_barathon_id = message.get("barathon_id")
                    deadline = loop.call_at(expires, self._stalled, peer)
                    try:
                        await peer.ws.send_json(message)
                    except asyncio.CancelledError:
                        if not peer.close or peer.close[0] != 1000:
                            raise
                    finally:
                        del message
                        peer.sending = None
                        peer.sending_barathon_id = None
                        deadline.cancel()
            except asyncio.CancelledError:
                if peer.active:
                    raise
            except Exception:
                self._invalidate(peer, 1013, "Reconnect and resync")
            if peer.close:
                code, reason = peer.close
                deadline = loop.call_later(self.CLOSE_TIMEOUT_SECONDS, peer.writer.cancel)
                try:
                    await peer.ws.close(code=code, reason=reason)
                except (Exception, asyncio.CancelledError):
                    pass
                finally:
                    deadline.cancel()
        finally:
            self._invalidate(peer)
            self._peers.pop(peer.ws, None)
            if peer.reader:
                peer.reader.cancel()

    def _stalled(self, peer):
        if peer.active:
            self._invalidate(peer, 1013, "Reconnect and resync")
        else:
            peer.writer.cancel()

    def enqueue(self, ws, message):
        peer = self._peers.get(ws)
        if not peer or not peer.active:
            return
        # Coalesce only unsent positions. Append at the tail so a fresh update
        # cannot jump ahead of an earlier expiry or a lifecycle notification.
        if message.get("type") in ("FRIEND_LOCATION_UPDATE", "FRIEND_LOCATION_EXPIRED"):
            uid = message.get("payload", {}).get("user_id")
            if uid is not None:
                for item in peer.pending:
                    old = item[1]
                    if (old.get("type") == "FRIEND_LOCATION_UPDATE"
                            and old.get("payload", {}).get("user_id") == uid):
                        peer.pending.remove(item)
                        break
        if len(peer.pending) >= self.MAX_PENDING:
            # Never silently drop a control event while pretending to be in sync.
            self._invalidate(peer, 1013, "Reconnect and resync")
            return
        expires = asyncio.get_running_loop().time() + self.DEFAULT_SEND_TIMEOUT_SECONDS
        peer.pending.append((expires, message))
        peer.ready.set()

    def active_web_sessions(self) -> set[str]:
        return {peer.session_digest for peer in self._peers.values() if peer.active and peer.session_digest}

    def invalidate_web_sessions(self, digests: set[str]):
        if digests:
            for peer in list(self._peers.values()):
                if peer.session_digest in digests:
                    self._invalidate(peer, 1008, "Web session revoked")

    def invalidate_barathon_user(
        self, barathon_id: int, user_id: int, code: int = 1008, reason: str = "Removed from barathon",
    ):
        self.clear_user_location(barathon_id, user_id)
        for ws in list(self.barathon_user_sockets.get(barathon_id, {}).get(user_id, ())):
            self._invalidate(self._peers[ws], code, reason)
        for ws in list(self.user_connections.get(user_id, ())):
            peer = self._peers[ws]
            if peer.sending_barathon_id == barathon_id:
                self._invalidate(peer, 1013, "Reconnect and resync")
            else:
                peer.pending = deque(item for item in peer.pending if item[1].get("barathon_id") != barathon_id)

    async def disconnect_and_close_barathon_user(
        self, barathon_id: int, user_id: int, code: int = 1008, reason: str = "Removed from barathon",
    ):
        self.invalidate_barathon_user(barathon_id, user_id, code, reason)
        await yield_loop(0)

    async def disconnect_and_close_user(self, user_id: int, code: int = 1008, reason: str = "User deleted"):
        affected_barathons = {
            room for room, locations in self.barathon_locations.items() if user_id in locations
        } | {
            room for room, members in self.barathon_user_sockets.items() if user_id in members
        }
        self.clear_user_all_locations(user_id)
        for peer in list(self._peers.values()):
            if peer.user_id == user_id:
                self._invalidate(peer, code, reason)
        # Queue removal for all observing clients before yielding the event loop.
        for room in sorted(affected_barathons):
            self.enqueue_to_barathon(room, {
                "type": "FRIEND_LOCATION_EXPIRED", "barathon_id": room, "payload": {"user_id": user_id},
            })
        await yield_loop(0)

    def invalidate_barathon_connections(self, barathon_id: int, code: int = 1000, reason: str = ""):
        self.clear_barathon_locations(barathon_id)
        for ws in list(self.barathon_connections.get(barathon_id, ())):
            self._invalidate(self._peers[ws], code, reason)

    async def close_barathon_connections(self, barathon_id: int, code: int = 1000, reason: str = ""):
        self.invalidate_barathon_connections(barathon_id, code, reason)
        await yield_loop(0)

    async def shutdown(self):
        peers = list(self._peers.values())
        for peer in peers:
            self._invalidate(peer, 1001, "Shutdown")
        await asyncio.gather(*(p.writer for p in peers if p.writer), return_exceptions=True)

    def enqueue_to_user(self, user_id: Union[int, str], payload: dict):
        for ws in list(self.user_connections.get(user_id, ())):
            self.enqueue(ws, payload)

    def close_user_channel(self, user_id: str):
        for ws in list(self.user_connections.get(user_id, ())):
            self._invalidate(self._peers[ws], 1000, "Request settled")

    def enqueue_to_barathon(self, barathon_id: int, payload: dict):
        for ws in list(self.barathon_connections.get(barathon_id, ())):
            self.enqueue(ws, payload)

    async def send_to_user(self, user_id: int, payload: dict):
        self.enqueue_to_user(user_id, payload)
        await yield_loop(0)

    async def broadcast_many_to_barathons(self, broadcasts: list[tuple[int, dict]]):
        for barathon_id, payload in broadcasts:
            self.enqueue_to_barathon(barathon_id, payload)
        await yield_loop(0)

    async def broadcast_to_barathon(self, barathon_id: int, payload: dict):
        await self.broadcast_many_to_barathons([(barathon_id, payload)])
