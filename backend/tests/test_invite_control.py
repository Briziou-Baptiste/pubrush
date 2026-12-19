import asyncio
import secrets
from datetime import timedelta

import pytest
from sqlalchemy import func, select
from starlette.websockets import WebSocketDisconnect

from app.models import BarathonJoinRequest, BarathonParticipant, BarathonParticipantRole, User, utc_now
from app.services.admission_service import REQUEST_TTL
from app.services.barathon_service import maintain_barathons
from test_barathon_guest_invitation import create_sample_barathon_with_code

SUBMIT = "/barathons/admissions"


def key_headers() -> dict:
    return {"X-Admission-Key": secrets.token_urlsafe(32)}


def submit_guest(client, barathon, headers, name="Invité attente"):
    return client.post(SUBMIT, headers=headers, json={"join_code": barathon.join_code, "username": name})


@pytest.fixture
def manual(db_session, test_user):
    barathon = create_sample_barathon_with_code(db_session, test_user)
    barathon.invitation_mode = "manual_approval"
    db_session.commit()
    return barathon


def decision_path(barathon, request_id):
    return f"/barathons/{barathon.id}/admissions/{request_id}/decision"


def test_guest_waiting_room_isolation_approval_and_revocation(client, db_session, manual, user_auth_headers):
    owner_socket = "/ws/me?token=" + user_auth_headers["Authorization"].split()[-1]
    key = key_headers()
    assert client.get(f"/barathons/by-code/{manual.join_code}").status_code == 409
    assert client.post("/barathons/join-guest", json={"join_code": manual.join_code, "username": "Guest"}).status_code == 409
    with client.websocket_connect(owner_socket) as organizer:
        response = submit_guest(client, manual, key)
        assert response.status_code == 202
        pending = response.json()
        assert set(pending) == {"id", "status", "expires_at"}
        assert organizer.receive_json() == {"type": "BARATHON_ADMISSIONS_CHANGED", "barathon_id": manual.id}
        assert db_session.scalar(select(func.count(User.id))) == 1
        assert db_session.scalar(select(func.count(BarathonParticipant.id))) == 1
        assert submit_guest(client, manual, key).json() == pending
        path = f"{SUBMIT}/{pending['id']}"
        assert client.get(path, headers=key_headers()).status_code == 404
        assert client.post(path + "/session", headers=key).status_code == 409
        ticket = client.post(path + "/ws-ticket", headers=key).json()["ticket"]
        ticket_bearer = {"Authorization": f"Bearer {ticket}"}
        assert client.get(f"/barathons/{manual.id}", headers=ticket_bearer).status_code == 401
        with pytest.raises(WebSocketDisconnect) as denied:
            with client.websocket_connect(f"/ws/barathons/{manual.id}?token={ticket}"):
                pass
        assert denied.value.code == 1008
        scoped = f"/ws/admissions/{pending['id']}?ticket={ticket}"
        with pytest.raises(WebSocketDisconnect):
            with client.websocket_connect(scoped, headers={"Origin": "https://foreign.invalid"}):
                pass
        with client.websocket_connect(scoped, headers={"Origin": "https://pubrush.com"}) as waiting:
            waiting.send_json({"type": "UPDATE_LOCATION", "latitude": 10, "longitude": 11})
            waiting.send_json({"type": "PING", "ping_id": "waiting"})
            assert waiting.receive_json()["type"] == "PONG"
            decision = decision_path(manual, pending["id"])
            approved = client.post(decision, headers=user_auth_headers, json={"decision": "approve"})
            assert approved.json()["barathon_id"] == manual.id
            assert waiting.receive_json() == {"type": "ADMISSION_STATUS_CHANGED", "request_id": pending["id"]}
            with pytest.raises(WebSocketDisconnect) as closed:
                waiting.receive_json()
            assert closed.value.code == 1000
            assert client.post(decision, headers=user_auth_headers, json={"decision": "approve"}).json() == approved.json()
        session = client.post(path + "/session", headers=key).json()["access_token"]
        guest_headers = {"Authorization": f"Bearer {session}"}
        view = client.get(f"/barathons/{manual.id}", headers=guest_headers).json()
        guest_id = next(item["user"]["id"] for item in view["participants"] if item["user"]["is_guest"])
        assert view["stops"]
        with client.websocket_connect(f"/ws/barathons/{manual.id}?token={session}") as room:
            kicked = client.delete(f"/barathons/{manual.id}/participants/{guest_id}", headers=user_auth_headers)
            assert kicked.status_code == 200
            with pytest.raises(WebSocketDisconnect) as revoked:
                room.receive_json()
            assert revoked.value.code == 1008
        assert client.get(path, headers=key).json()["status"] == "cancelled"
        assert client.post(path + "/session", headers=key).status_code == 409
        assert client.post(decision, headers=user_auth_headers, json={"decision": "approve"}).status_code == 409
        assert submit_guest(client, manual, key).json()["status"] == "cancelled"
        assert client.get(f"/barathons/{manual.id}", headers=guest_headers).status_code == 403
        assert db_session.scalar(select(func.count(BarathonParticipant.id))) == 1


def test_registered_pending_access_and_host_direct_grant(
    client, db_session, manual, test_user_2, user_auth_headers, user_2_auth_headers,
):
    prefix = f"/barathons/{manual.id}"
    pending = client.post(
        SUBMIT, headers=user_2_auth_headers | key_headers(), json={"join_code": manual.join_code},
    ).json()
    assert pending["status"] == "pending"
    second = client.post(SUBMIT, headers=user_2_auth_headers | key_headers(), json={"join_code": manual.join_code})
    assert second.status_code == 409
    assert second.json()["id"] == pending["id"]
    for path in (prefix, prefix + "/active-view", prefix + "/expenses", prefix + "/roles", prefix + "/my-role"):
        assert client.get(path, headers=user_2_auth_headers).status_code == 403
    assert client.post(prefix + "/save", headers=user_2_auth_headers, json={"name": "pending"}).status_code == 403
    assert client.get("/barathons/my/active", headers=user_2_auth_headers).json() is None
    assert client.get(prefix + "/admissions", headers=user_2_auth_headers).status_code == 403
    assert client.get(f"{SUBMIT}/{pending['id']}", headers=user_auth_headers).status_code == 404
    assert client.post(
        prefix + "/participants", headers=user_auth_headers, json={"participant_user_ids": [test_user_2.id]},
    ).status_code == 200
    assert client.get(f"{SUBMIT}/{pending['id']}", headers=user_2_auth_headers).json()["status"] == "approved"


def test_delegation_separate_from_festive_role_and_preserves_closure(
    client, db_session, manual, test_user_2, test_roles, user_auth_headers, user_2_auth_headers,
):
    prefix = f"/barathons/{manual.id}"
    db_session.add(BarathonParticipant(barathon_id=manual.id, user_id=test_user_2.id, role="participant"))
    db_session.add(BarathonParticipantRole(
        barathon_id=manual.id, user_id=test_user_2.id, role_id=test_roles[0].id,
    ))
    db_session.commit()
    role_path = f"{prefix}/participants/{test_user_2.id}/role"
    assert client.get(prefix + "/admissions", headers=user_2_auth_headers).status_code == 403
    assert client.patch(role_path, headers=user_2_auth_headers, json={"role": "co_host"}).status_code == 403
    assert client.patch(role_path, headers=user_auth_headers, json={"role": "co_host"}).status_code == 200
    assert client.patch(prefix + "/invitation", headers=user_2_auth_headers, json={
        "mode": "closed", "revision": 0,
    }).status_code == 403
    pending = submit_guest(client, manual, key_headers()).json()
    decision = decision_path(manual, pending["id"])
    assert client.post(decision, headers=user_2_auth_headers, json={"decision": "reject"}).json()["status"] == "rejected"
    assert client.patch(role_path, headers=user_auth_headers, json={"role": "participant"}).status_code == 200
    assert client.get(prefix + "/admissions", headers=user_2_auth_headers).status_code == 403
    # The historical Capitaine still finishes after losing co_host.
    assert client.post(prefix + "/finish", headers=user_2_auth_headers).status_code == 200


def test_co_host_can_pilot_but_cannot_finish_without_historical_role(
    client, db_session, manual, test_user_2, user_auth_headers, user_2_auth_headers,
):
    prefix = f"/barathons/{manual.id}"
    db_session.add(BarathonParticipant(barathon_id=manual.id, user_id=test_user_2.id, role="co_host"))
    db_session.commit()
    assert client.post(prefix + "/finish", headers=user_2_auth_headers).status_code == 403
    stop_id = manual.stops[0].id
    assert client.post(f"{prefix}/stops/{stop_id}/timer", headers=user_2_auth_headers,
                       json={"action": "set_duration", "version": 0, "duration_seconds": 300}).status_code == 204
    assert client.post(f"{prefix}/next-step?expected_stop_id={stop_id}", headers=user_2_auth_headers).status_code == 200
    assert client.post(prefix + "/stop", headers=user_2_auth_headers).status_code == 403
    assert client.patch(f"{prefix}/participants/{test_user_2.id}/role", headers=user_auth_headers,
                        json={"role": "participant"}).status_code == 200
    assert client.post(prefix + "/stop", headers=user_2_auth_headers).status_code == 403
    assert client.get(prefix, headers=user_auth_headers).json()["status"] == "started"
    assert client.post(prefix + "/stop", headers=user_auth_headers).status_code == 200


def test_mode_switch_rotation_cancel_expiry_and_retention(client, db_session, manual, user_auth_headers):
    prefix = f"/barathons/{manual.id}"
    first_key = key_headers()
    first = submit_guest(client, manual, first_key).json()
    original_code = manual.join_code
    opened = client.patch(prefix + "/invitation", headers=user_auth_headers, json={"mode": "open_code", "revision": 0})
    assert opened.json()["revision"] == 1
    assert submit_guest(client, manual, first_key).json()["status"] == "pending"
    second = submit_guest(client, manual, key_headers(), "Instantané")
    assert second.status_code == 201
    assert second.json()["status"] == "approved"
    rotated = client.post(prefix + "/invitation/rotate-code", headers=user_auth_headers, json={"revision": 1})
    assert rotated.status_code == 200 and rotated.json()["join_code"] != original_code
    assert client.post(prefix + "/invitation/rotate-code", headers=user_auth_headers, json={"revision": 1}).status_code == 409
    assert client.get(f"{SUBMIT}/{first['id']}", headers=first_key).json()["status"] == "cancelled"
    assert client.get(f"/barathons/by-code/{original_code}").status_code == 404
    assert client.patch(prefix + "/invitation", headers=user_auth_headers, json={
        "mode": "closed", "revision": 2,
    }).status_code == 200
    assert client.get(f"/barathons/by-code/{manual.join_code}").status_code == 404
    assert client.post("/barathons/join-guest", json={"join_code": manual.join_code, "username": "Blocked"}).status_code == 404
    assert client.post(prefix + "/participants", headers=user_auth_headers, json={"participant_user_ids": [-1]}).status_code == 409
    assert client.patch(prefix + "/invitation", headers=user_auth_headers, json={
        "mode": "manual_approval", "revision": 3,
    }).status_code == 200
    key = key_headers()
    request_id = submit_guest(client, manual, key).json()["id"]
    row = db_session.get(BarathonJoinRequest, request_id)
    assert row.expires_at - row.created_at == REQUEST_TTL
    row.expires_at = utc_now() - timedelta(seconds=1)
    db_session.commit()
    assert client.get(f"{SUBMIT}/{request_id}", headers=key).json()["status"] == "cancelled"
    assert client.post(decision_path(manual, request_id), headers=user_auth_headers, json={"decision": "approve"}).status_code == 409
    asyncio.run(maintain_barathons())
    db_session.refresh(row)
    assert row.status == "cancelled"
    row.decided_at = utc_now() - timedelta(days=8)
    db_session.commit()
    asyncio.run(maintain_barathons())
    assert client.get(f"{SUBMIT}/{request_id}", headers=key).status_code == 404


def test_cancel_idempotent_caps_pending_and_never_approves(client, manual, user_auth_headers):
    for index in range(29):
        assert submit_guest(client, manual, key_headers(), f"Invité {index}").status_code == 202
    key = key_headers()
    final = submit_guest(client, manual, key).json()
    assert submit_guest(client, manual, key_headers()).status_code == 429
    for _ in range(2):
        assert client.post(f"{SUBMIT}/{final['id']}/cancel", headers=key).json()["status"] == "cancelled"
    assert client.post(decision_path(manual, final["id"]), headers=user_auth_headers, json={"decision": "approve"}).status_code == 409
    assert submit_guest(client, manual, key_headers()).status_code == 202


def test_creation_default_is_delayed_and_legacy_existing_rows_stay_open(
    client, db_session, test_user, user_auth_headers, monkeypatch,
):
    historic = create_sample_barathon_with_code(db_session, test_user)
    now = utc_now()
    payload = {
        "name": "Création sans champ d’invitation", "start_datetime": now.isoformat(),
        "end_datetime": (now + timedelta(hours=2)).isoformat(),
        "travel_time_between_bars_minutes": 10, "max_time_in_bar_minutes": 30,
    }
    monkeypatch.delenv("PUBRUSH_MANUAL_APPROVAL_DEFAULT", raising=False)
    assert client.post("/barathons", headers=user_auth_headers, json=payload).json()["invitation_mode"] == "open_code"
    monkeypatch.setenv("PUBRUSH_MANUAL_APPROVAL_DEFAULT", "true")
    assert client.post("/barathons", headers=user_auth_headers, json=payload).json()["invitation_mode"] == "manual_approval"
    assert client.get(f"/barathons/by-code/{historic.join_code}").status_code == 200


def test_watcher_cancels_before_failed_barathon_can_admit(client, db_session, manual, user_auth_headers):
    key = key_headers()
    request_id = submit_guest(client, manual, key).json()["id"]
    manual.status = "planned"
    manual.has_started = False
    manual.start_datetime = utc_now() - timedelta(hours=2)
    db_session.commit()
    asyncio.run(maintain_barathons())
    db_session.refresh(manual)
    assert manual.status == "failed"
    assert client.get(f"{SUBMIT}/{request_id}", headers=key).json()["status"] == "cancelled"
    assert client.post(decision_path(manual, request_id), headers=user_auth_headers, json={"decision": "approve"}).status_code == 409


def test_recipe_lookup_discloses_only_open_invitation_preview(client, db_session, manual):
    path = "/barathons/invitations/lookup"
    payload = {"join_code": manual.join_code}
    assert client.post(path, json=payload).json() == {"mode": "manual_approval"}
    manual.invitation_mode = "open_code"
    db_session.commit()
    response = client.post(path, json=payload)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert set(response.json()) == {"mode", "name", "start_datetime", "creator_username"}
    assert response.json()["name"] == manual.name
    manual.invitation_mode = "closed"
    db_session.commit()
    assert client.post(path, json=payload).status_code == 404


def test_recipe_participant_removal_refreshes_remaining_non_manager(
    client, db_session, manual, test_user_2, user_auth_headers, user_2_auth_headers,
):
    db_session.add(BarathonParticipant(barathon_id=manual.id, user_id=test_user_2.id, role="participant"))
    db_session.commit()
    guest = submit_guest(client, manual, key_headers()).json()
    assert client.post(decision_path(manual, guest["id"]), headers=user_auth_headers,
                       json={"decision": "approve"}).status_code == 200
    view = client.get(f"/barathons/{manual.id}", headers=user_auth_headers).json()
    guest_id = next(item["user"]["id"] for item in view["participants"] if item["user"]["is_guest"])
    with client.websocket_connect("/ws/me?token=" + user_2_auth_headers["Authorization"].split()[-1]) as remaining:
        assert client.delete(f"/barathons/{manual.id}/participants/{guest_id}", headers=user_auth_headers).status_code == 200
        assert remaining.receive_json() == {"type": "BARATHON_LIST_REFRESH", "barathon_id": manual.id}
        current = client.get(f"/barathons/{manual.id}", headers=user_2_auth_headers).json()
        assert all(item["user"]["id"] != guest_id for item in current["participants"])
