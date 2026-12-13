from datetime import datetime, timedelta, timezone
import time

import pytest
from starlette.websockets import WebSocketDisconnect

from app.models import Barathon, BarathonParticipant, BarathonStop, PhotoSecureGuest
from app.security import create_access_token
from app.websocket.registry import ws_manager


def _create_barathon(db_session, creator, join_code: str, status: str = "started"):
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    b = Barathon(
        name=f"Pilote {join_code}",
        start_datetime=now,
        end_datetime=now + timedelta(hours=4),
        has_started=(status == "started"),
        status=status,
        travel_time_between_bars_minutes=10,
        max_time_in_bar_minutes=45,
        created_by_user_id=creator.id,
        join_code=join_code,
    )
    db_session.add(b)
    db_session.flush()

    db_session.add(BarathonParticipant(barathon_id=b.id, user_id=creator.id, role="creator"))
    db_session.add_all(
        [
            BarathonStop(
                barathon_id=b.id,
                name="Bar Alpha",
                latitude=43.6010,
                longitude=1.4410,
                stop_order=1,
            ),
            BarathonStop(
                barathon_id=b.id,
                name="Bar Beta",
                latitude=43.6020,
                longitude=1.4420,
                stop_order=2,
            ),
        ]
    )
    db_session.commit()
    db_session.refresh(b)
    return b


def test_mixed_mobile_web_bidirectional_gps_steps_expiry_and_closure(
    client, db_session, test_user
):
    barathon = _create_barathon(db_session, test_user, "PILOT-MIX1", status="started")
    orga_token = create_access_token({"sub": str(test_user.id)})

    # 1. Web guest joins via code + pseudo
    join_res = client.post(
        "/barathons/join-guest",
        json={"join_code": "PILOT-MIX1", "username": "SophieWeb"},
    )
    assert join_res.status_code == 201
    join_data = join_res.json()
    guest_token = join_data["access_token"]
    guest_id = join_data["user"]["id"]

    # Non-regression Photo Mystère: guest receives PhotoSecureGuest eligibility
    secure_guest = (
        db_session.query(PhotoSecureGuest)
        .filter_by(user_id=guest_id, barathon_id=barathon.id)
        .first()
    )
    assert secure_guest is not None

    # 2. Bidirectional GPS over shared WebSocket room
    with client.websocket_connect(
        f"/ws/barathons/{barathon.id}?token={orga_token}"
    ) as ws_orga, client.websocket_connect(
        f"/ws/barathons/{barathon.id}?token={guest_token}"
    ) as ws_guest:
        # Heartbeat check
        ws_guest.send_json({"type": "PING"})
        assert ws_guest.receive_json() == {"type": "PONG"}

        # Mobile organizer sends GPS -> Web guest receives it
        ws_orga.send_json(
            {"type": "UPDATE_LOCATION", "latitude": 43.6041, "longitude": 1.4441}
        )
        assert ws_orga.receive_json()["type"] == "FRIEND_LOCATION_UPDATE"
        guest_received = ws_guest.receive_json()
        assert guest_received["type"] == "FRIEND_LOCATION_UPDATE"
        assert guest_received["payload"]["user_id"] == test_user.id
        assert guest_received["payload"]["is_guest"] is False

        # Web guest sends GPS -> Mobile organizer receives it
        ws_guest.send_json(
            {"type": "UPDATE_LOCATION", "latitude": 43.6052, "longitude": 1.4452}
        )
        assert ws_guest.receive_json()["type"] == "FRIEND_LOCATION_UPDATE"
        orga_received = ws_orga.receive_json()
        assert orga_received["type"] == "FRIEND_LOCATION_UPDATE"
        assert orga_received["payload"]["user_id"] == guest_id
        assert orga_received["payload"]["is_guest"] is True

        # 3. Organizer advances step -> Web guest receives BARATHON_NEXT_STEP
        step_res = client.post(
            f"/barathons/{barathon.id}/next-step",
            headers={"Authorization": f"Bearer {orga_token}"},
        )
        assert step_res.status_code == 200
        assert ws_orga.receive_json()["type"] == "BARATHON_NEXT_STEP"
        guest_step_msg = ws_guest.receive_json()
        assert guest_step_msg["type"] == "BARATHON_NEXT_STEP"
        assert guest_step_msg["payload"]["next_stop_index"] == 1

        # 4. Simulated TTL expiration (> 60s) purges guest location
        ws_manager.barathon_location_timestamps[barathon.id][guest_id] = time.time() - 65.0
        expired = ws_manager.purge_expired_locations(max_age_seconds=60.0)
        assert guest_id in expired.get(barathon.id, [])

        # 5. Finish barathon -> broadcasts BARATHON_STOPPED, closes sockets, purges RAM
        finish_res = client.post(
            f"/barathons/{barathon.id}/finish",
            headers={"Authorization": f"Bearer {orga_token}"},
        )
        assert finish_res.status_code == 200
        assert ws_guest.receive_json()["type"] == "BARATHON_STOPPED"
        assert ws_manager.get_barathon_locations(barathon.id) == []

    # Subsequent join on finished barathon is rejected (400)
    late_res = client.post(
        "/barathons/join-guest",
        json={"join_code": "PILOT-MIX1", "username": "LateWeb"},
    )
    assert late_res.status_code == 400


def test_guest_session_isolation_rbac_and_revocation_broadcast(
    client, db_session, test_user, test_user_2
):
    barathon_a = _create_barathon(db_session, test_user, "PILOT-ISO-A", status="started")
    barathon_b = _create_barathon(db_session, test_user_2, "PILOT-ISO-B", status="started")
    orga_a_token = create_access_token({"sub": str(test_user.id)})

    join_res = client.post(
        "/barathons/join-guest",
        json={"join_code": "PILOT-ISO-A", "username": "GuestA"},
    )
    assert join_res.status_code == 201
    guest_a_token = join_res.json()["access_token"]
    guest_a_id = join_res.json()["user"]["id"]

    # Isolation: GuestA cannot read Barathon B via REST or WS
    other_rest = client.get(
        f"/barathons/{barathon_b.id}",
        headers={"Authorization": f"Bearer {guest_a_token}"},
    )
    assert other_rest.status_code == 403

    with pytest.raises(WebSocketDisconnect):
        with client.websocket_connect(
            f"/ws/barathons/{barathon_b.id}?token={guest_a_token}"
        ) as ws_forbidden:
            ws_forbidden.receive_json()

    # RBAC: GuestA cannot advance step or finish Barathon A
    assert (
        client.post(
            f"/barathons/{barathon_a.id}/next-step",
            headers={"Authorization": f"Bearer {guest_a_token}"},
        ).status_code
        == 403
    )
    assert (
        client.post(
            f"/barathons/{barathon_a.id}/finish",
            headers={"Authorization": f"Bearer {guest_a_token}"},
        ).status_code
        == 403
    )

    # Revocation: Organizer removes GuestA -> GuestA socket closed, GPS purged,
    # organizer receives FRIEND_LOCATION_EXPIRED, and GuestA gets 403 on REST
    with client.websocket_connect(
        f"/ws/barathons/{barathon_a.id}?token={orga_a_token}"
    ) as ws_orga, client.websocket_connect(
        f"/ws/barathons/{barathon_a.id}?token={guest_a_token}"
    ) as ws_guest:
        ws_guest.send_json(
            {"type": "UPDATE_LOCATION", "latitude": 43.6033, "longitude": 1.4433}
        )
        assert ws_guest.receive_json()["type"] == "FRIEND_LOCATION_UPDATE"
        assert ws_orga.receive_json()["type"] == "FRIEND_LOCATION_UPDATE"

        del_res = client.delete(
            f"/barathons/{barathon_a.id}/participants/{guest_a_id}",
            headers={"Authorization": f"Bearer {orga_a_token}"},
        )
        assert del_res.status_code == 200

        # Organizer receives immediate expiry notice for revoked guest
        expired_msg = ws_orga.receive_json()
        assert expired_msg["type"] == "FRIEND_LOCATION_EXPIRED"
        assert expired_msg["payload"]["user_id"] == guest_a_id
        assert ws_manager.get_barathon_locations(barathon_a.id) == []

        # Revoked guest's socket is closed by server with 1008
        with pytest.raises(WebSocketDisconnect) as exc:
            ws_guest.receive_json()
        assert exc.value.code == 1008

    # Revoked guest's subsequent REST and WS access is strictly denied
    for path in (
        f"/barathons/{barathon_a.id}",
        f"/barathons/{barathon_a.id}/active-view",
        f"/barathons/{barathon_a.id}/my-role",
        f"/barathons/{barathon_a.id}/roles",
        f"/barathons/{barathon_a.id}/expenses",
        f"/barathons/{barathon_a.id}/photo-mystery",
    ):
        res = client.get(path, headers={"Authorization": f"Bearer {guest_a_token}"})
        assert res.status_code == 403, f"Expected 403 on {path}, got {res.status_code}"

    assert (
        db_session.query(PhotoSecureGuest)
        .filter_by(user_id=guest_a_id, barathon_id=barathon_a.id)
        .first()
        is None
    )

    with pytest.raises(WebSocketDisconnect) as exc_reconnect:
        with client.websocket_connect(
            f"/ws/barathons/{barathon_a.id}?token={guest_a_token}"
        ):
            pass
    assert exc_reconnect.value.code == 1008


def test_snapshot_preserves_real_age_and_mobile_compatible_fields(
    client, db_session, test_user
):
    barathon = _create_barathon(db_session, test_user, "PILOT-AGE1", status="started")
    orga_token = create_access_token({"sub": str(test_user.id)})

    join_res = client.post(
        "/barathons/join-guest",
        json={"join_code": "PILOT-AGE1", "username": "AgeGuest"},
    )
    assert join_res.status_code == 201
    guest_token = join_res.json()["access_token"]

    # Seed an existing organizer location that is already 42 seconds old
    ws_manager.set_user_location(
        barathon.id,
        test_user.id,
        {
            "user_id": test_user.id,
            "username": test_user.username,
            "latitude": 43.6041,
            "longitude": 1.4441,
            "is_guest": False,
        },
    )
    ws_manager.barathon_location_timestamps[barathon.id][test_user.id] = time.time() - 42.0

    with client.websocket_connect(
        f"/ws/barathons/{barathon.id}?token={guest_token}"
    ) as ws_guest:
        snap = ws_guest.receive_json()
        assert snap["type"] == "FRIENDS_LOCATIONS_SNAPSHOT"
        locs = snap["payload"]["locations"]
        assert len(locs) == 1
        loc = locs[0]
        # Existing mobile client fields preserved identically
        assert loc["user_id"] == test_user.id
        assert loc["username"] == test_user.username
        assert loc["latitude"] == 43.6041
        assert loc["longitude"] == 1.4441
        assert loc["is_guest"] is False
        # Additive real-age metadata prevents client TTL extension on reconnect
        assert isinstance(loc["age_seconds"], (int, float))
        assert 42.0 <= loc["age_seconds"] <= 55.0
        assert isinstance(loc["updated_at"], str) and len(loc["updated_at"]) > 10

        # Boundary check: a point at exactly 60.0s is strictly expired (never served)
        ws_manager.barathon_location_timestamps[barathon.id][test_user.id] = time.time() - 60.0
        assert ws_manager.get_barathon_locations(barathon.id) == []

        # Live UPDATE_LOCATION also includes additive age_seconds=0.0 + updated_at
        ws_guest.send_json(
            {"type": "UPDATE_LOCATION", "latitude": 43.6048, "longitude": 1.4448}
        )
        upd = ws_guest.receive_json()
        assert upd["type"] == "FRIEND_LOCATION_UPDATE"
        assert upd["payload"]["age_seconds"] == 0.0
        assert isinstance(upd["payload"]["updated_at"], str)

    ws_manager.clear_barathon_locations(barathon.id)


def test_uvicorn_access_and_error_logs_redact_synthetic_jwt():
    import logging
    from uvicorn.logging import AccessFormatter
    from app.core.logging_filter import SensitiveDataFilter

    synthetic_jwt = "eyJhbGciOiJIUzI1NiJ9.synthetic_payload_only.synthetic_sig_12345"
    flt = SensitiveDataFilter()

    # 1. uvicorn.access 5-tuple record must format cleanly via AccessFormatter AND mask JWT
    access_rec = logging.LogRecord(
        "uvicorn.access",
        logging.INFO,
        "",
        0,
        '%s - "%s %s HTTP/%s" %d',
        ("127.0.0.1:50000", "GET", f"/ws/barathons/42?token={synthetic_jwt}", "1.1", 101),
        None,
    )
    assert flt.filter(access_rec) is True
    formatted_access = AccessFormatter('%(client_addr)s - "%(request_line)s" %(status_code)s').format(
        access_rec
    )
    assert synthetic_jwt not in formatted_access
    assert "token=[REDACTED]" in formatted_access

    # 2. uvicorn.error WebSocket log line & Bearer header log line must also mask synthetic JWT
    ws_rec = logging.LogRecord(
        "uvicorn.error",
        logging.INFO,
        "",
        0,
        '%s - "WebSocket %s" [accepted]',
        ("127.0.0.1:50000", f"/ws/barathons/42?token={synthetic_jwt}"),
        None,
    )
    assert flt.filter(ws_rec) is True
    formatted_ws = ws_rec.getMessage()
    assert synthetic_jwt not in formatted_ws
    assert "token=[REDACTED]" in formatted_ws

    bearer_rec = logging.LogRecord(
        "app.auth",
        logging.WARNING,
        "",
        0,
        "Rejected Authorization: Bearer %s",
        (synthetic_jwt,),
        None,
    )
    assert flt.filter(bearer_rec) is True
    formatted_bearer = bearer_rec.getMessage()
    assert synthetic_jwt not in formatted_bearer
    assert "Bearer [REDACTED]" in formatted_bearer


def test_ws_gps_and_pong_share_a_monotonic_clock_across_wall_rollback(
    client, db_session, test_user, monkeypatch
):
    from datetime import datetime
    from app.api.routes import ws as ws_route
    from app.websocket import manager as manager_mod

    mono_ms = 1_000_000.0
    wall_time = 1_700_000_000.0
    monkeypatch.setattr(manager_mod, "location_clock_ms", lambda: mono_ms)
    monkeypatch.setattr(ws_route, "location_clock_ms", lambda: mono_ms)
    monkeypatch.setattr(manager_mod.time, "time", lambda: wall_time)

    barathon = _create_barathon(db_session, test_user, "PILOT-TIME", status="started")
    orga_token = create_access_token({"sub": str(test_user.id)})

    join_res = client.post(
        "/barathons/join-guest",
        json={"join_code": "PILOT-TIME", "username": "ClockGuest"},
    )
    assert join_res.status_code == 201
    guest_token = join_res.json()["access_token"]

    original = ws_manager.set_user_location(
        barathon.id,
        test_user.id,
        {
            "user_id": test_user.id,
            "username": test_user.username,
            "latitude": 43.6041,
            "longitude": 1.4441,
            "is_guest": False,
        },
    )

    mono_ms += 55_000
    wall_time += 35

    with client.websocket_connect(
        f"/ws/barathons/{barathon.id}?token={guest_token}"
    ) as ws_guest:
        snap = ws_guest.receive_json()
        assert snap["type"] == "FRIENDS_LOCATIONS_SNAPSHOT"
        assert isinstance(snap.get("server_time"), str)
        datetime.fromisoformat(snap["server_time"])
        captured = snap["payload"]["locations"][0]
        assert captured["age_seconds"] == 55
        assert captured["recorded_at_server_mono_ms"] == original["recorded_at_server_mono_ms"]
        assert datetime.fromisoformat(captured["updated_at"]).timestamp() == wall_time - 35


        # Legacy PING without ping_id preserves exact {"type": "PONG"} mobile contract
        ws_guest.send_json({"type": "PING"})
        assert ws_guest.receive_json() == {"type": "PONG"}

        # Web PONG retains ISO time and uses the same clock as the GPS stamp.
        mono_ms += 6_000
        wall_time += 6
        ws_guest.send_json({"type": "PING", "ping_id": 42})
        pong = ws_guest.receive_json()
        assert pong["type"] == "PONG"
        assert pong["ping_id"] == 42
        assert isinstance(pong.get("server_time"), str)
        datetime.fromisoformat(pong["server_time"])
        assert pong["server_mono_ms"] - captured["recorded_at_server_mono_ms"] == 61_000

        # Live UPDATE_LOCATION broadcasts server_time on envelope
        ws_guest.send_json(
            {"type": "UPDATE_LOCATION", "latitude": 43.6048, "longitude": 1.4448}
        )
        upd = ws_guest.receive_json()
        assert upd["type"] == "FRIEND_LOCATION_UPDATE"
        assert isinstance(upd.get("server_time"), str)
        datetime.fromisoformat(upd["server_time"])
        assert upd["payload"]["recorded_at_server_mono_ms"] == pong["server_mono_ms"]
        assert upd["payload"]["age_seconds"] == 0
        assert upd["payload"]["updated_at"] == upd["server_time"]

    with client.websocket_connect(f"/ws/me?token={orga_token}") as ws_me:
        ws_me.send_json({"type": "PING", "ping_id": "me-1"})
        me_pong = ws_me.receive_json()
        assert me_pong["type"] == "PONG"
        assert me_pong["ping_id"] == "me-1"
        assert isinstance(me_pong.get("server_time"), str)

    ws_manager.clear_barathon_locations(barathon.id)


def test_ws_manager_monotonic_ttl_ignores_backward_wall_clock_step(monkeypatch):
    from app.websocket import manager as manager_mod

    wall_clock = 1_700_000_000.0
    mono_clock = 1_000.0

    monkeypatch.setattr(manager_mod.time, "time", lambda: wall_clock)
    monkeypatch.setattr(manager_mod, "location_clock_ms", lambda: mono_clock * 1000)

    mgr = manager_mod.WSManager()
    mgr.set_user_location(
        77,
        9,
        {"user_id": 9, "username": "MonoUser", "latitude": 43.6, "longitude": 1.4},
    )

    # Wall clock steps BACKWARDS by 45s while monotonic clock advances +60.5s
    wall_clock -= 45.0
    mono_clock += 60.5

    # Monotonic TTL guarantees expiration despite backward wall-clock jump!
    assert mgr.get_barathon_locations(77, max_age_seconds=60.0) == []

    # Also verify proactive purge at exact 60.0s monotonic threshold
    mgr.set_user_location(
        77,
        10,
        {"user_id": 10, "username": "ExactUser", "latitude": 43.6, "longitude": 1.4},
    )
    wall_clock -= 30.0
    mono_clock += 60.0
    expired = mgr.purge_expired_locations(max_age_seconds=60.0)
    assert 10 in expired.get(77, [])


def test_delete_account_notifies_active_barathon_peers_and_invalidates_session(
    client, db_session, test_user, test_user_2
):
    barathon = _create_barathon(db_session, test_user, "PILOT-DEL1", status="started")
    db_session.add(
        BarathonParticipant(barathon_id=barathon.id, user_id=test_user_2.id, role="participant")
    )
    db_session.commit()

    orga_token = create_access_token({"sub": str(test_user.id)})
    disposable_token = create_access_token({"sub": str(test_user_2.id)})

    with client.websocket_connect(
        f"/ws/barathons/{barathon.id}?token={orga_token}"
    ) as ws_orga, client.websocket_connect(
        f"/ws/barathons/{barathon.id}?token={disposable_token}"
    ) as ws_disposable, client.websocket_connect(
        f"/ws/me?token={disposable_token}"
    ) as ws_disposable_me:
        ws_disposable.send_json(
            {"type": "UPDATE_LOCATION", "latitude": 43.6041, "longitude": 1.4441}
        )
        assert ws_disposable.receive_json()["type"] == "FRIEND_LOCATION_UPDATE"
        assert ws_orga.receive_json()["type"] == "FRIEND_LOCATION_UPDATE"

        del_res = client.delete(
            "/me",
            headers={"Authorization": f"Bearer {disposable_token}"},
        )
        assert del_res.status_code == 200

        expired_msg = ws_orga.receive_json()
        assert expired_msg["type"] == "FRIEND_LOCATION_EXPIRED"
        assert expired_msg["payload"]["user_id"] == test_user_2.id
        assert ws_manager.get_barathon_locations(barathon.id) == []

        with pytest.raises(WebSocketDisconnect) as exc_room:
            ws_disposable.receive_json()
        assert exc_room.value.code == 1008

        with pytest.raises(WebSocketDisconnect) as exc_me:
            ws_disposable_me.receive_json()
        assert exc_me.value.code == 1008

    assert (
        client.get("/me", headers={"Authorization": f"Bearer {disposable_token}"}).status_code
        == 401
    )
    with pytest.raises(WebSocketDisconnect) as exc_ws_after:
        with client.websocket_connect(
            f"/ws/barathons/{barathon.id}?token={disposable_token}"
        ):
            pass
    assert exc_ws_after.value.code == 1008


def test_disconnect_and_close_does_not_block_on_slow_websocket_close():
    import asyncio
    import time
    from app.websocket.manager import WSManager

    class SlowHalfOpenWebSocket:
        def __init__(self):
            self.close_started = asyncio.Event()
            self.close_calls = []

        async def accept(self):
            return None

        async def close(self, code: int = 1000, reason: str = ""):
            self.close_calls.append((code, reason))
            self.close_started.set()
            await asyncio.sleep(5.0)

    async def scenario():
        mgr = WSManager()
        ws_me = SlowHalfOpenWebSocket()
        ws_room = SlowHalfOpenWebSocket()
        ws_revoked = SlowHalfOpenWebSocket()
        await mgr.connect_user(77, ws_me)
        await mgr.connect_barathon(99, 77, ws_room)
        await mgr.connect_barathon(101, 88, ws_revoked)
        mgr.set_user_location(99, 77, {"user_id": 77, "latitude": 48.8, "longitude": 2.3})
        mgr.set_user_location(101, 88, {"user_id": 88, "latitude": 48.81, "longitude": 2.31})

        start = time.monotonic()
        await mgr.disconnect_and_close_user(77, code=1008, reason="User deleted")
        await mgr.disconnect_and_close_barathon_user(101, 88, code=1008, reason="Removed from barathon")
        elapsed = time.monotonic() - start

        assert elapsed < 1.2, f"WS close stalled for {elapsed:.2f}s"
        assert ws_me.close_started.is_set()
        assert ws_room.close_started.is_set()
        assert ws_revoked.close_started.is_set()
        assert ws_me.close_calls == [(1008, "User deleted")]
        assert ws_room.close_calls == [(1008, "User deleted")]
        assert ws_revoked.close_calls == [(1008, "Removed from barathon")]
        assert mgr.get_barathon_locations(99) == []
        assert mgr.get_barathon_locations(101) == []
        assert 77 not in mgr.user_connections
        assert 99 not in mgr.barathon_user_sockets
        assert 101 not in mgr.barathon_user_sockets

        for task in list(mgr._closing_tasks):
            task.cancel()
            try:
                await task
            except asyncio.CancelledError:
                pass

    asyncio.run(scenario())


class _RecordingFakeWebSocket:
    """Async fake WebSocket recording payloads, timestamps, and close frames."""

    def __init__(self, send_delay: float = 0.0, send_error=None, close_delay: float = 0.0):
        import asyncio

        self.send_delay = send_delay
        self.send_error = send_error
        self.close_delay = close_delay
        self.messages = []
        self.received_at = []
        self.close_calls = []
        self.send_started = asyncio.Event()

    async def accept(self):
        return None

    async def send_json(self, payload):
        import asyncio

        self.send_started.set()
        if self.send_delay > 0:
            await asyncio.sleep(self.send_delay)
        if self.send_error is not None:
            raise self.send_error
        self.received_at.append(time.monotonic())
        self.messages.append(payload)

    async def close(self, code: int = 1000, reason: str = ""):
        import asyncio

        self.close_calls.append((code, reason))
        if self.close_delay > 0:
            await asyncio.sleep(self.close_delay)


def _ordered_blocked_and_fast_sockets(blocked_delay: float = 5.0, fast_count: int = 2):
    """Return (ws_blocked, fast_sockets) ordered so set iteration visits ws_blocked first."""
    while True:
        ws_blocked = _RecordingFakeWebSocket(send_delay=blocked_delay)
        fast_sockets = [_RecordingFakeWebSocket() for _ in range(fast_count)]
        if list({ws_blocked, *fast_sockets})[0] is ws_blocked:
            return ws_blocked, fast_sockets


async def _cleanup_ws_manager_state(mgr, barathon_ids=(), user_ids=()):
    import asyncio

    for task in list(mgr._broadcast_tasks) + list(mgr._closing_tasks):
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass

    for b_id in barathon_ids:
        for ws in list(mgr.barathon_connections.get(b_id, set())):
            mgr.socket_barathon_user.pop(ws, None)
        mgr.barathon_connections.pop(b_id, None)
        mgr.barathon_user_sockets.pop(b_id, None)
        mgr.clear_barathon_locations(b_id)

    for u_id in user_ids:
        mgr.user_connections.pop(u_id, None)


def test_ws_manager_broadcast_to_barathon_is_concurrent_and_bounded():
    import asyncio
    from app.websocket.manager import WSManager

    async def scenario():
        mgr = WSManager()
        ws_blocked, (ws_fast_1, ws_fast_2) = _ordered_blocked_and_fast_sockets(
            blocked_delay=5.0, fast_count=2
        )
        await mgr.connect_barathon(301, 10, ws_blocked)
        await mgr.connect_barathon(301, 11, ws_fast_1)
        await mgr.connect_barathon(301, 12, ws_fast_2)

        payload = {
            "type": "FRIEND_LOCATION_EXPIRED",
            "barathon_id": 301,
            "payload": {"user_id": 99},
        }
        start = time.monotonic()
        await mgr.broadcast_to_barathon(301, payload)
        elapsed = time.monotonic() - start

        try:
            assert elapsed < 0.6, f"broadcast_to_barathon stalled for {elapsed:.3f}s"
            assert ws_blocked.send_started.is_set()
            assert ws_blocked.messages == []
            for ws_fast in (ws_fast_1, ws_fast_2):
                assert ws_fast.messages == [payload]
                assert len(ws_fast.received_at) == 1
                assert (ws_fast.received_at[0] - start) < 0.15
            assert len(mgr._broadcast_tasks) == 1
        finally:
            await _cleanup_ws_manager_state(mgr, barathon_ids=(301,), user_ids=(10, 11, 12))

        # Secondary per-socket send timeout and send exception detach stalled/dead peers cleanly.
        mgr2 = WSManager()
        mgr2.DEFAULT_SEND_TIMEOUT_SECONDS = 0.05
        ws_slow = _RecordingFakeWebSocket(send_delay=5.0)
        ws_dead = _RecordingFakeWebSocket(send_error=RuntimeError("broken pipe"))
        ws_ok = _RecordingFakeWebSocket()
        await mgr2.connect_barathon(302, 20, ws_slow)
        await mgr2.connect_barathon(302, 21, ws_dead)
        await mgr2.connect_barathon(302, 22, ws_ok)

        try:
            start2 = time.monotonic()
            await mgr2.broadcast_to_barathon(302, payload, timeout_seconds=0.02)
            assert ws_ok.messages == [payload]
            assert (ws_ok.received_at[0] - start2) < 0.15
            assert ws_dead not in mgr2.barathon_connections.get(302, set())

            await asyncio.sleep(0.08)
            assert ws_slow not in mgr2.barathon_connections.get(302, set())
            assert ws_slow not in mgr2.socket_barathon_user
            assert 20 not in mgr2.barathon_user_sockets.get(302, {})
            assert mgr2._broadcast_tasks == set()
        finally:
            await _cleanup_ws_manager_state(mgr2, barathon_ids=(302,), user_ids=(20, 21, 22))

    asyncio.run(scenario())


def test_remove_participant_async_route_not_blocked_by_stalled_peer(
    db_session, test_user, test_user_2
):
    import asyncio
    import httpx
    from app.db import get_db
    from app.main import app

    barathon = _create_barathon(db_session, test_user, "PILOT-WSS-REM", status="started")
    db_session.add(
        BarathonParticipant(barathon_id=barathon.id, user_id=test_user_2.id, role="participant")
    )
    db_session.commit()

    orga_token = create_access_token({"sub": str(test_user.id)})
    revoked_token = create_access_token({"sub": str(test_user_2.id)})

    def override_get_db():
        try:
            yield db_session
        finally:
            pass

    async def scenario():
        app.dependency_overrides[get_db] = override_get_db
        ws_revoked = _RecordingFakeWebSocket()
        ws_blocked, (ws_fast_1, ws_fast_2) = _ordered_blocked_and_fast_sockets(
            blocked_delay=5.0, fast_count=2
        )

        await ws_manager.connect_barathon(barathon.id, test_user_2.id, ws_revoked)
        await ws_manager.connect_barathon(barathon.id, test_user.id, ws_blocked)
        await ws_manager.connect_barathon(barathon.id, test_user.id + 100, ws_fast_1)
        await ws_manager.connect_barathon(barathon.id, test_user.id + 101, ws_fast_2)
        ws_manager.set_user_location(
            barathon.id,
            test_user_2.id,
            {"user_id": test_user_2.id, "latitude": 43.6041, "longitude": 1.4441},
        )

        transport = httpx.ASGITransport(app=app)
        try:
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                start = time.monotonic()
                del_res = await ac.delete(
                    f"/barathons/{barathon.id}/participants/{test_user_2.id}",
                    headers={"Authorization": f"Bearer {orga_token}"},
                )
                elapsed = time.monotonic() - start

                assert del_res.status_code == 200
                assert elapsed < 0.8, f"DELETE participant stalled for {elapsed:.3f}s"

                # Immediate RAM purge and DB deletion
                assert ws_manager.get_barathon_locations(barathon.id) == []
                assert test_user_2.id not in ws_manager.barathon_locations.get(barathon.id, {})
                db_session.expire_all()
                assert (
                    db_session.query(BarathonParticipant)
                    .filter_by(barathon_id=barathon.id, user_id=test_user_2.id)
                    .first()
                    is None
                )

                after_get = await ac.get(
                    f"/barathons/{barathon.id}",
                    headers={"Authorization": f"Bearer {revoked_token}"},
                )
                assert after_get.status_code == 403

                # Revoked socket closed with 1008 and never receives FRIEND_LOCATION_EXPIRED
                assert ws_revoked.close_calls == [(1008, "Removed from barathon")]
                assert ws_revoked.messages == []

                # Fast peers receive expiry immediately despite blocked peer
                expected_msg = {
                    "type": "FRIEND_LOCATION_EXPIRED",
                    "barathon_id": barathon.id,
                    "payload": {"user_id": test_user_2.id},
                }
                assert ws_blocked.send_started.is_set()
                assert ws_blocked.messages == []
                for ws_fast in (ws_fast_1, ws_fast_2):
                    assert ws_fast.messages == [expected_msg]
                    assert (ws_fast.received_at[0] - start) < 0.15
        finally:
            await _cleanup_ws_manager_state(
                ws_manager,
                barathon_ids=(barathon.id,),
                user_ids=(test_user.id, test_user_2.id),
            )
            app.dependency_overrides.clear()

    asyncio.run(scenario())


def test_delete_me_async_route_across_multiple_barathons_with_stalled_peers(
    db_session, test_user, test_user_2
):
    import asyncio
    import httpx
    from sqlalchemy import func
    from app.db import get_db
    from app.main import app
    from app.models import PasswordResetToken, User

    barathons = [
        _create_barathon(db_session, test_user, f"PILOT-ME-{idx}", status="started")
        for idx in range(5)
    ]
    for b in barathons:
        db_session.add(
            BarathonParticipant(barathon_id=b.id, user_id=test_user_2.id, role="participant")
        )
    db_session.add(
        PasswordResetToken(
            email=test_user_2.email,
            token="123456",
            expires_at=datetime.now(timezone.utc).replace(tzinfo=None) + timedelta(hours=1),
        )
    )
    db_session.commit()

    deleted_user_id = test_user_2.id
    deleted_email = test_user_2.email
    disposable_token = create_access_token({"sub": str(deleted_user_id)})
    barathon_ids = [b.id for b in barathons]

    def override_get_db():
        try:
            yield db_session
        finally:
            pass

    async def scenario():
        app.dependency_overrides[get_db] = override_get_db
        ws_me = _RecordingFakeWebSocket()
        await ws_manager.connect_user(deleted_user_id, ws_me)

        room_sockets = []
        for idx, b in enumerate(barathons):
            ws_user_room = _RecordingFakeWebSocket()
            ws_blocked, (ws_fast_1, ws_fast_2) = _ordered_blocked_and_fast_sockets(
                blocked_delay=5.0, fast_count=2
            )
            await ws_manager.connect_barathon(b.id, deleted_user_id, ws_user_room)
            await ws_manager.connect_barathon(b.id, test_user.id, ws_blocked)
            await ws_manager.connect_barathon(b.id, test_user.id + 200 + idx, ws_fast_1)
            await ws_manager.connect_barathon(b.id, test_user.id + 300 + idx, ws_fast_2)
            ws_manager.set_user_location(
                b.id,
                deleted_user_id,
                {"user_id": deleted_user_id, "latitude": 43.6041 + idx * 0.001, "longitude": 1.4441},
            )
            room_sockets.append((b.id, ws_user_room, ws_blocked, ws_fast_1, ws_fast_2))

        transport = httpx.ASGITransport(app=app)
        try:
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as ac:
                start = time.monotonic()
                del_res = await ac.delete(
                    "/me",
                    headers={"Authorization": f"Bearer {disposable_token}"},
                )
                elapsed = time.monotonic() - start

                assert del_res.status_code == 200
                assert elapsed < 0.8, f"DELETE /me across 5 barathons stalled for {elapsed:.3f}s"

                # All RAM locations purged immediately across every barathon
                for b_id in barathon_ids:
                    assert ws_manager.get_barathon_locations(b_id) == []
                    assert deleted_user_id not in ws_manager.barathon_locations.get(b_id, {})

                # DB user, participant memberships, and password reset tokens purged
                db_session.expire_all()
                assert db_session.get(User, deleted_user_id) is None
                assert (
                    db_session.query(BarathonParticipant)
                    .filter_by(user_id=deleted_user_id)
                    .all()
                    == []
                )
                assert (
                    db_session.query(PasswordResetToken)
                    .filter(func.lower(PasswordResetToken.email) == deleted_email.lower())
                    .all()
                    == []
                )

                # Deleted user's JWT is immediately rejected with 401
                me_res = await ac.get(
                    "/me",
                    headers={"Authorization": f"Bearer {disposable_token}"},
                )
                assert me_res.status_code == 401

                # Deleted user's /ws/me and /ws/barathons/{id} sockets closed 1008 with no broadcast
                assert ws_me.close_calls == [(1008, "User deleted")]
                assert ws_me.messages == []
                for b_id, ws_user_room, ws_blocked, ws_fast_1, ws_fast_2 in room_sockets:
                    assert ws_user_room.close_calls == [(1008, "User deleted")]
                    assert ws_user_room.messages == []
                    assert ws_blocked.send_started.is_set()
                    assert ws_blocked.messages == []

                    expected_msg = {
                        "type": "FRIEND_LOCATION_EXPIRED",
                        "barathon_id": b_id,
                        "payload": {"user_id": deleted_user_id},
                    }
                    for ws_fast in (ws_fast_1, ws_fast_2):
                        assert ws_fast.messages == [expected_msg]
                        assert (ws_fast.received_at[0] - start) < 0.15
        finally:
            await _cleanup_ws_manager_state(
                ws_manager,
                barathon_ids=barathon_ids,
                user_ids=(deleted_user_id, test_user.id),
            )
            app.dependency_overrides.clear()

    asyncio.run(scenario())


def test_location_expiry_watcher_uses_bounded_batch_broadcast(monkeypatch):
    import asyncio
    from app.core import lifespan as lifespan_mod

    async def scenario():
        barathon_ids = (401, 402, 403)
        rooms = []
        for idx, b_id in enumerate(barathon_ids):
            ws_blocked, (ws_fast,) = _ordered_blocked_and_fast_sockets(
                blocked_delay=5.0, fast_count=1
            )
            await ws_manager.connect_barathon(b_id, 1000 + idx, ws_blocked)
            await ws_manager.connect_barathon(b_id, 2000 + idx, ws_fast)
            ws_manager.set_user_location(
                b_id,
                3000 + idx,
                {"user_id": 3000 + idx, "latitude": 43.6, "longitude": 1.4},
                recorded_at=time.time() - 120.0,
            )
            rooms.append((b_id, 3000 + idx, ws_blocked, ws_fast))

        async def stop_after_one_iteration(_seconds):
            raise asyncio.CancelledError

        monkeypatch.setattr(lifespan_mod.asyncio, "sleep", stop_after_one_iteration)

        try:
            start = time.monotonic()
            try:
                await lifespan_mod.location_expiry_watcher(interval_seconds=15, max_age_seconds=60.0)
            except asyncio.CancelledError:
                pass
            elapsed = time.monotonic() - start

            assert elapsed < 0.6, f"location_expiry_watcher stalled for {elapsed:.3f}s"
            for b_id, expired_uid, ws_blocked, ws_fast in rooms:
                assert ws_manager.get_barathon_locations(b_id) == []
                assert ws_blocked.send_started.is_set()
                assert ws_fast.messages == [
                    {
                        "type": "FRIEND_LOCATION_EXPIRED",
                        "barathon_id": b_id,
                        "payload": {"user_id": expired_uid},
                    }
                ]
                assert (ws_fast.received_at[0] - start) < 0.15
        finally:
            await _cleanup_ws_manager_state(ws_manager, barathon_ids=barathon_ids)

    asyncio.run(scenario())

