"""Regression cases for blocked transports, ordering and application revocation."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import WebSocket, WebSocketDisconnect

from app.api.routes import ws as routes
from app.websocket.manager import WSManager


class Socket:
    def __init__(self):
        self.release = asyncio.Event()
        self.sent = []
        self.closed = []
        self.inflight = self.peak = 0

    async def accept(self):
        pass

    async def send_json(self, payload):
        self.inflight += 1
        self.peak = max(self.peak, self.inflight)
        try:
            if payload["type"] != "FRIEND_LOCATION_EXPIRED":
                await self.release.wait()
            self.sent.append(payload)
        finally:
            self.inflight -= 1

    async def close(self, code, reason=""):
        assert not self.inflight
        self.closed.append(code)


def test_32_blocked_updates_fifo_expiry_and_terminal_delivery():
    async def scenario():
        m = WSManager()
        slow, fast = Socket(), Socket()
        fast.release.set()
        await m.connect_barathon(1, 10, slow)
        await m.connect_barathon(1, 11, fast)
        baseline = asyncio.all_tasks()
        updates = [{"type": "FRIEND_LOCATION_UPDATE", "payload": {"user_id": i}} for i in range(32)]
        expired = {"type": "FRIEND_LOCATION_EXPIRED", "payload": {"user_id": 0}}
        await asyncio.gather(*(m.broadcast_to_barathon(1, u) for u in updates))
        await m.broadcast_to_barathon(1, expired)
        assert not asyncio.all_tasks() - baseline
        assert fast.sent == updates + [expired]
        assert slow.peak == 1 and not slow.sent
        assert len(m._peers[slow].pending) == 32
        slow.release.set()
        await asyncio.sleep(0)
        assert slow.sent == updates + [expired]
        terminal = {"type": "BARATHON_STOPPED"}
        m.enqueue(slow, terminal)
        await m.close_barathon_connections(1)
        assert slow.sent[-1] == terminal and slow.closed == [1000]
        assert not m._peers

    asyncio.run(scenario())


@pytest.mark.parametrize("room", [True, False])
def test_overflow_isolates_only_lagging_peer_and_caps_admission(room):
    async def scenario():
        m = WSManager()
        m.MAX_PENDING = 3
        m.MAX_PEERS = 2
        slow, fast = Socket(), Socket()
        fast.release.set()
        for ws in (slow, fast):
            if room:
                await m.connect_barathon(1, 10, ws)
            else:
                await m.connect_user(10, ws)
        with pytest.raises(WebSocketDisconnect):
            await m.connect_user(20, Socket())
        for i in range(10):
            event = {"type": "BARATHON_LIST_REFRESH", "seq": i}
            if room:
                await m.broadcast_to_barathon(1, event)
            else:
                await m.send_to_user(10, event)
        assert fast.sent == [{"type": "BARATHON_LIST_REFRESH", "seq": i} for i in range(10)]
        assert not slow.sent and slow.closed == [1013]
        assert not m.active(slow) and m.active(fast)
        await m.shutdown()
        assert not m._peers

    asyncio.run(scenario())


@pytest.mark.parametrize("room", [True, False])
def test_no_command_after_failed_close_even_if_receive_returns_ping(monkeypatch, room):
    async def scenario():
        m, ws = WSManager(), Socket()
        monkeypatch.setattr(routes, "ws_manager", m)
        monkeypatch.setattr(routes, "authenticate_websocket", AsyncMock(return_value=(SimpleNamespace(id=1), None)))
        monkeypatch.setattr(routes, "get_barathon_participant_info", AsyncMock(return_value=("started", True)))
        reading = asyncio.Event()

        async def receive():
            reading.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                return {"type": "PING"}

        ws.receive_json = receive
        ws.close = AsyncMock(side_effect=OSError("broken transport"))
        task = asyncio.create_task(routes.ws_barathon(ws, 1) if room else routes.ws_me(ws))
        await asyncio.wait_for(reading.wait(), 1)
        await m.disconnect_and_close_user(1)
        await asyncio.wait_for(task, 1)
        assert ws.close.await_args.kwargs["code"] == 1008
        assert not ws.peak and not m._peers

    asyncio.run(scenario())


def test_revocation_during_location_check_does_not_restore_marker(monkeypatch):
    async def scenario():
        m, ws = WSManager(), Socket()
        monkeypatch.setattr(routes, "ws_manager", m)
        monkeypatch.setattr(routes, "authenticate_websocket", AsyncMock(return_value=(SimpleNamespace(id=1), None)))

        async def check(**kwargs):
            if m.active(ws):
                await m.disconnect_and_close_barathon_user(1, 1)
            return "started", True

        monkeypatch.setattr(routes, "get_barathon_participant_info", check)
        ws.receive_json = AsyncMock(return_value={"type": "UPDATE_LOCATION", "latitude": 1, "longitude": 2})
        await routes.ws_barathon(ws, 1)
        assert not m.barathon_locations and not ws.peak and ws.closed == [1008]

    asyncio.run(scenario())


def test_uvicorn_paused_transport_never_reopens_application_channel():
    from uvicorn import Config
    from uvicorn.protocols.websockets.websockets_impl import WebSocketProtocol
    from uvicorn.server import ServerState
    from websockets.protocol import State

    async def scenario():
        async def app(scope, receive, send):
            pass

        frames = []
        proto = WebSocketProtocol(Config(app, lifespan="off", log_config=None), ServerState(), {})
        proto.scope = {"type": "websocket", "path": "/test", "client": None, "query_string": b"", "root_path": ""}
        proto.transport = SimpleNamespace(is_closing=lambda: False, write=lambda data: frames.append(data[0] & 15))
        proto.state = State.OPEN
        proto.handshake_completed_event.set()
        gate = asyncio.Event()
        proto.transfer_data_task = asyncio.create_task(gate.wait())
        ws = WebSocket(proto.scope, AsyncMock(return_value={"type": "websocket.connect"}), proto.asgi_send)
        m = WSManager()
        m.DEFAULT_SEND_TIMEOUT_SECONDS = m.CLOSE_TIMEOUT_SECONDS = 0.03
        try:
            await m.connect_barathon(42, 12, ws)
            proto.pause_writing()
            await m.broadcast_to_barathon(42, {"type": "FRIEND_LOCATION_UPDATE"})
            await m.broadcast_to_barathon(42, {"type": "FRIEND_LOCATION_EXPIRED"})
            assert frames == [1]
            await asyncio.wait_for(asyncio.shield(m._peers[ws].writer), 1)
            await m.disconnect_and_close_barathon_user(42, 12)
            proto.resume_writing()
            with pytest.raises(WebSocketDisconnect):
                await m.receive(ws)
            m.enqueue(ws, {"type": "PONG"})
            await asyncio.sleep(0)
            assert frames == [1, 8]
            assert not m._peers and not m.socket_barathon_user
        finally:
            gate.set()
            await asyncio.gather(proto.transfer_data_task, return_exceptions=True)

    asyncio.run(scenario())


def test_expiry_removes_pending_coordinates_but_keeps_fresh_successor():
    async def scenario():
        m, ws = WSManager(), Socket()
        await m.connect_barathon(1, 10, ws)
        old = {"type": "FRIEND_LOCATION_UPDATE", "payload": {"user_id": 1}}
        expired = {"type": "FRIEND_LOCATION_EXPIRED", "payload": {"user_id": 1}}
        fresh = {"type": old["type"], "payload": {"user_id": 1, "new": True}}
        control = {"type": "BARATHON_NEXT_STEP"}
        for msg in (old, control, expired, fresh):
            m.enqueue(ws, msg)
        ws.release.set()
        await asyncio.sleep(0)
        assert ws.sent == [control, expired, fresh]
        await m.shutdown()

    asyncio.run(scenario())
