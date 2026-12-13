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


