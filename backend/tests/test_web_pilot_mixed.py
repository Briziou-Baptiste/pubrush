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

        # Revoked guest's socket is closed by server
        with pytest.raises(WebSocketDisconnect):
            ws_guest.receive_json()

    # Revoked guest's subsequent REST reconciliation receives 403
    after_revoke = client.get(
        f"/barathons/{barathon_a.id}",
        headers={"Authorization": f"Bearer {guest_a_token}"},
    )
    assert after_revoke.status_code == 403
