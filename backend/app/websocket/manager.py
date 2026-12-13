import asyncio
from datetime import datetime, timezone
import math
import time
from collections import defaultdict
from typing import Optional, Union
from fastapi import WebSocket


def location_clock_ms() -> float:
    # Linux CLOCK_BOOTTIME keeps counting through host suspend and ignores wall-clock steps.
    if hasattr(time, "CLOCK_BOOTTIME"):
        return time.clock_gettime(time.CLOCK_BOOTTIME) * 1000
    return time.monotonic() * 1000


class WSManager:
    DEFAULT_BROADCAST_TIMEOUT_SECONDS = 0.2
    DEFAULT_SEND_TIMEOUT_SECONDS = 2.0

    def __init__(self):
        self.user_connections: dict[int, set[WebSocket]] = defaultdict(set)
        self.barathon_connections: dict[int, set[WebSocket]] = defaultdict(set)
        self.barathon_user_sockets: dict[int, dict[int, set[WebSocket]]] = defaultdict(lambda: defaultdict(set))
        self.socket_barathon_user: dict[WebSocket, tuple[int, int]] = {}
        self.barathon_locations: dict[int, dict[int, dict]] = defaultdict(dict)
        self.barathon_location_timestamps: dict[int, dict[int, float]] = defaultdict(dict)
        self._closing_tasks: set[asyncio.Task] = set()
        self._broadcast_tasks: set[asyncio.Task] = set()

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

    async def connect_user(self, user_id: int, websocket: WebSocket):
        try:
            await websocket.accept()
        except Exception:
            pass
        self.user_connections[user_id].add(websocket)

    async def connect_barathon(
        self,
        barathon_id: int,
        websocket_or_user_id: Union[WebSocket, int],
        maybe_websocket: Optional[WebSocket] = None,
    ):
        if maybe_websocket is None:
            websocket: WebSocket = websocket_or_user_id  # type: ignore
            user_id: Optional[int] = None
        else:
            user_id = int(websocket_or_user_id)  # type: ignore
            websocket = maybe_websocket

        try:
            await websocket.accept()
        except Exception:
            pass

        self.barathon_connections[barathon_id].add(websocket)
        if user_id is not None:
            self.barathon_user_sockets[barathon_id][user_id].add(websocket)
            self.socket_barathon_user[websocket] = (barathon_id, user_id)

    def disconnect_user(self, user_id: int, websocket: WebSocket):
        self.user_connections[user_id].discard(websocket)
        if not self.user_connections[user_id]:
            self.user_connections.pop(user_id, None)

    def disconnect_barathon(self, barathon_id: int, websocket: WebSocket):
        self.barathon_connections[barathon_id].discard(websocket)
        if not self.barathon_connections[barathon_id]:
            self.barathon_connections.pop(barathon_id, None)

        entry = self.socket_barathon_user.pop(websocket, None)
        if entry:
            b_id, u_id = entry
            if b_id in self.barathon_user_sockets:
                self.barathon_user_sockets[b_id][u_id].discard(websocket)
                if not self.barathon_user_sockets[b_id][u_id]:
                    self.barathon_user_sockets[b_id].pop(u_id, None)
                if not self.barathon_user_sockets[b_id]:
                    self.barathon_user_sockets.pop(b_id, None)

    @staticmethod
    async def _safe_close_socket(ws: WebSocket, code: int, reason: str) -> None:
        try:
            await ws.close(code=code, reason=reason)
        except Exception:
            pass

    async def _run_bounded_tasks(
        self,
        coros: list,
        tracking_set: set[asyncio.Task],
        timeout_seconds: float,
    ) -> None:
        if not coros:
            return
        tasks: set[asyncio.Task] = set()
        for coro in coros:
            task = asyncio.create_task(coro)
            tracking_set.add(task)
            task.add_done_callback(tracking_set.discard)
            tasks.add(task)
        await asyncio.wait(tasks, timeout=timeout_seconds)

    async def _close_sockets(
        self,
        sockets: list[WebSocket],
        code: int,
        reason: str,
        handshake_wait_seconds: float = 0.2,
    ) -> None:
        # Wait briefly for responsive clients/TestClient without letting dead/half-open
        # sockets stall HTTP deletion or revocation endpoints for Uvicorn's 10s close_timeout.
        await self._run_bounded_tasks(
            [self._safe_close_socket(ws, code=code, reason=reason) for ws in sockets],
            self._closing_tasks,
            handshake_wait_seconds,
        )

    def _pop_barathon_user_sockets(self, barathon_id: int, user_id: int) -> list[WebSocket]:
        user_map = self.barathon_user_sockets.get(barathon_id)
        if not user_map:
            return []
        sockets = list(user_map.pop(user_id, set()))
        room = self.barathon_connections.get(barathon_id)
        for ws in sockets:
            self.socket_barathon_user.pop(ws, None)
            if room is not None:
                room.discard(ws)
        if not user_map:
            self.barathon_user_sockets.pop(barathon_id, None)
        if room is not None and not room:
            self.barathon_connections.pop(barathon_id, None)
        return sockets

    async def disconnect_and_close_barathon_user(
        self,
        barathon_id: int,
        user_id: int,
        code: int = 1008,
        reason: str = "Removed from barathon",
    ) -> None:
        self.clear_user_location(barathon_id, user_id)
        sockets = self._pop_barathon_user_sockets(barathon_id, user_id)
        await self._close_sockets(sockets, code=code, reason=reason)

    async def disconnect_and_close_user(self, user_id: int, code: int = 1008, reason: str = "User deleted"):
        # 1. Purge all location data in memory
        self.clear_user_all_locations(user_id)

        # 2. Gather and detach all /ws/me and /ws/barathons/{id} sockets for this user
        sockets_to_close = list(self.user_connections.pop(user_id, set()))
        for barathon_id in list(self.barathon_user_sockets.keys()):
            sockets_to_close.extend(self._pop_barathon_user_sockets(barathon_id, user_id))

        # 3. Close all detached sockets concurrently with bounded handshake wait
        await self._close_sockets(sockets_to_close, code=code, reason=reason)

    async def close_barathon_connections(self, barathon_id: int, code: int = 1000, reason: str = ""):
        # Purge locations
        self.clear_barathon_locations(barathon_id)

        # Detach and close all active sockets in this barathon room
        barathon_ws_set = list(self.barathon_connections.pop(barathon_id, set()))
        self.barathon_user_sockets.pop(barathon_id, None)
        for ws in barathon_ws_set:
            self.socket_barathon_user.pop(ws, None)
        await self._close_sockets(barathon_ws_set, code=code, reason=reason)

    async def send_to_user(self, user_id: int, payload: dict):
        dead = []
        for ws in list(self.user_connections.get(user_id, set())):
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.disconnect_user(user_id, ws)

    async def _send_barathon_json(
        self,
        barathon_id: int,
        ws: WebSocket,
        payload: dict,
    ) -> None:
        """Send JSON to one room socket under a secondary hard timeout and detach on failure."""
        try:
            await asyncio.wait_for(
                ws.send_json(payload),
                timeout=self.DEFAULT_SEND_TIMEOUT_SECONDS,
            )
        except asyncio.CancelledError:
            raise
        except Exception:
            self.disconnect_barathon(barathon_id, ws)

    async def broadcast_many_to_barathons(
        self,
        broadcasts: list[tuple[int, dict]],
        timeout_seconds: float = DEFAULT_BROADCAST_TIMEOUT_SECONDS,
    ) -> None:
        """Concurrently broadcast payloads across barathon rooms within one global timeout."""
        coros = [
            self._send_barathon_json(barathon_id, ws, payload)
            for barathon_id, payload in broadcasts
            for ws in list(self.barathon_connections.get(barathon_id, set()))
        ]
        await self._run_bounded_tasks(coros, self._broadcast_tasks, timeout_seconds)

    async def broadcast_to_barathon(
        self,
        barathon_id: int,
        payload: dict,
        timeout_seconds: float = DEFAULT_BROADCAST_TIMEOUT_SECONDS,
    ) -> None:
        """Concurrently broadcast a payload to all sockets in one barathon room."""
        await self.broadcast_many_to_barathons(
            [(barathon_id, payload)],
            timeout_seconds=timeout_seconds,
        )
