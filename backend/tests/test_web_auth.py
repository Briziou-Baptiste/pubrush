import os
from datetime import timedelta

import pytest
from sqlalchemy import select, text, update
from starlette.websockets import WebSocketDisconnect

from app.core.lifespan import revalidate_web_sessions
from app.core.logging_filter import SensitiveDataFilter
from app.models import BarathonParticipant, BarathonParticipantRole, BarathonJoinRequest, PasswordResetToken, User, WebSession, WsTicket, utc_now
from app.services import web_auth
from test_invite_control import decision_path, key_headers, manual, submit_guest


HOST = "https://pubrush.com"
ORIGIN = {"Origin": HOST}
WS = "wss://pubrush.com"


def sign_in(client, user, password="password123"):
    response = client.post(HOST + "/auth/login", headers=ORIGIN, json={"email": user.email, "password": password})
    assert response.status_code == 200, response.text
    return response


def csrf(response):
    return {**ORIGIN, web_auth.CSRF_HEADER: response.json()["csrf_token"]}


def issue(client, headers, barathon_id=None):
    payload = {"scope": "barathon", "barathon_id": barathon_id} if barathon_id else {"scope": "me"}
    response = client.post(HOST + "/auth/ws-ticket", headers=headers, json=payload)
    assert response.status_code == 200, response.text
    assert response.json()["expires_in"] == 30
    assert response.headers["cache-control"] == "no-store"
    return response.json()["ticket"]


def connect(client, path, ticket, headers=ORIGIN):
    return client.websocket_connect(
        WS + path, headers=dict(headers),
        subprotocols=[web_auth.WS_PROTOCOL, web_auth.WS_TICKET_PREFIX + ticket],
    )


def denied(socket):
    with pytest.raises(WebSocketDisconnect) as error, socket:
        pytest.fail("The WebSocket handshake succeeded")
    assert error.value.code == 1008


def test_cookie_csrf_and_rotation(client, test_user, db_session, user_auth_headers):
    payload = {"email": test_user.email, "password": "password123"}
    for headers in ({}, {"Origin": "null"}, {"Origin": "https://admin.pubrush.com"}):
        forbidden = client.post(HOST + "/auth/login", headers=headers, json=payload)
        assert forbidden.status_code == 403
        assert "set-cookie" not in forbidden.headers

    first = sign_in(client, test_user)
    attributes = first.headers["set-cookie"].lower()
    assert all(value in attributes for value in ("secure", "httponly", "samesite=strict", "path=/", "max-age=86400"))
    assert "domain=" not in attributes
    assert first.headers["cache-control"] == "no-store"
    secret = client.cookies[web_auth.COOKIE_NAME]
    assert secret not in first.text and "access_token" not in first.json()
    assert db_session.scalar(select(WebSession.digest)) == web_auth.digest(secret)
    assert client.get(HOST + "/auth/session").json() == first.json()
    assert client.get(HOST + "/me", headers={"Origin": "https://admin.pubrush.com"}).status_code == 403

    for headers in ({}, ORIGIN, {web_auth.CSRF_HEADER: first.json()["csrf_token"]},
                    {**csrf(first), "Origin": "https://admin.pubrush.com"}):
        assert client.put(HOST + "/me", headers=headers, json={"username": "changed"}).status_code == 403
    assert client.put(HOST + "/me", headers=csrf(first), json={"username": "changed"}).status_code == 200
    assert client.get(HOST + "/me", headers=user_auth_headers).status_code == 401

    second = sign_in(client, test_user)
    assert client.cookies[web_auth.COOKIE_NAME] != secret
    assert client.post(HOST + "/auth/logout", headers=csrf(first)).status_code == 403
    assert client.get(HOST + "/auth/session", headers={"Cookie": f"{web_auth.COOKIE_NAME}={secret}"}).status_code == 401
    assert client.post(HOST + "/auth/logout", headers=csrf(second)).status_code == 204


def test_websocket_cookie_origin_scope_replay_and_disconnect(client, manual, test_user, user_auth_headers):
    login = sign_in(client, test_user)
    csrf_headers = csrf(login)
    token = user_auth_headers["Authorization"].split()[-1]
    denied(client.websocket_connect(f"{WS}/ws/me?token={token}", headers=dict(ORIGIN)))
    # Simulate the native Android derived Origin and an independent legacy client.
    with client.websocket_connect(
        f"wss://api.pubrush.com/ws/me?token={token}", headers={"Origin": "https://api.pubrush.com", "Cookie": ""},
    ) as native:
        native.send_json({"type": "PING"})
        assert native.receive_json()["type"] == "PONG"

    room = f"/ws/barathons/{manual.id}"
    ticket = issue(client, csrf_headers, manual.id)
    denied(connect(client, "/ws/me", ticket))
    denied(connect(client, room, ticket, headers={"Origin": "https://admin.pubrush.com"}))
    denied(connect(client, room, ticket, headers={}))
    denied(connect(client, room, ticket, headers={**ORIGIN, "Cookie": ""}))
    revoked_ticket = issue(client, csrf_headers)
    secret = client.cookies[web_auth.COOKIE_NAME]
    with connect(client, room, ticket) as current:
        assert current.accepted_subprotocol == web_auth.WS_PROTOCOL
        current.send_json({"type": "PING"})
        assert current.receive_json()["type"] == "PONG"
        denied(connect(client, room, ticket))
        assert client.post(HOST + "/auth/logout", headers=csrf_headers).status_code == 204
        with pytest.raises(WebSocketDisconnect) as closed:
            current.receive_json()
        assert closed.value.code == 1008
    denied(connect(client, "/ws/me", revoked_ticket, headers={**ORIGIN, "Cookie": f"{web_auth.COOKIE_NAME}={secret}"}))


def test_ticket_and_session_expire_independently(client, test_user, db_session):
    login = sign_in(client, test_user)
    headers = csrf(login)
    ticket = issue(client, headers)
    assert db_session.scalar(select(WsTicket.digest)) == web_auth.digest(ticket)
    db_session.execute(update(WsTicket).values(expires_at=utc_now() - timedelta(seconds=1)))
    db_session.commit()
    denied(connect(client, "/ws/me", ticket))

    ticket = issue(client, headers)
    db_session.execute(update(WebSession).values(expires_at=utc_now() + timedelta(seconds=1)))
    db_session.commit()
    with connect(client, "/ws/me", ticket) as current:
        with pytest.raises(WebSocketDisconnect) as closed:
            current.receive_json()
        assert closed.value.code == 1008
    assert client.get(HOST + "/auth/session").status_code == 401
    assert client.post(HOST + "/auth/ws-ticket", headers=headers, json={"scope": "me"}).status_code == 401
    web_auth.prune_expired(db_session)
    assert db_session.scalar(select(WebSession.digest)) is None
    assert db_session.scalar(select(WsTicket.digest)) is None


@pytest.mark.parametrize("reset", [False, True])
def test_password_update_revokes_all_web_sessions(client, test_user, db_session, user_auth_headers, reset):
    first = sign_in(client, test_user)
    first_secret = client.cookies.pop(web_auth.COOKIE_NAME)
    second = sign_in(client, test_user)
    second_secret = client.cookies[web_auth.COOKIE_NAME]
    first_cookie = {"Cookie": f"{web_auth.COOKIE_NAME}={first_secret}"}
    issue(client, csrf(first) | first_cookie)
    with connect(client, "/ws/me", issue(client, csrf(second))) as current:
        if reset:
            code = "123456"
            db_session.add(PasswordResetToken(
                email=test_user.email, token=code, expires_at=utc_now() + timedelta(minutes=5),
            ))
            db_session.commit()
            changed = client.post("/forgot-password/reset", json={
                "email": test_user.email, "code": code, "new_password": "updated-password123",
            })
        else:
            changed = client.post(HOST + "/change-password", headers=csrf(second), json={
                "old_password": "password123", "new_password": "updated-password123",
            })
        assert changed.status_code == 200, changed.text
        client.portal.call(revalidate_web_sessions)
        with pytest.raises(WebSocketDisconnect) as closed:
            current.receive_json()
        assert closed.value.code == 1008
    for secret in (first_secret, second_secret):
        assert client.get(HOST + "/auth/session", headers={"Cookie": f"{web_auth.COOKIE_NAME}={secret}"}).status_code == 401
    assert db_session.scalar(select(WsTicket.digest)) is None
    assert client.get("/me", headers=user_auth_headers).status_code == 200


def test_admin_surfaces_and_cookie_account_deletion(client, test_user, admin_user, db_session):
    for path in ("/docs", "/docs/oauth2-redirect", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404
    assert client.get("/health").status_code == 200
    assert client.get("/admin/stats").status_code == 401
    member = sign_in(client, test_user)
    assert client.get(HOST + "/admin/stats").status_code == 403
    assert client.delete(HOST + "/me", headers=ORIGIN).status_code == 403
    with connect(client, "/ws/me", issue(client, csrf(member))) as current:
        deleted = client.delete(HOST + "/me", headers=csrf(member))
        assert deleted.status_code == 200
        assert "max-age=0" in deleted.headers["set-cookie"].lower()
        with pytest.raises(WebSocketDisconnect):
            current.receive_json()
    assert db_session.scalar(select(WebSession.digest)) is None

    sign_in(client, admin_user, "adminpassword")
    assert client.get(HOST + "/admin/stats").status_code == 200
    admin_user.is_admin = False
    db_session.commit()
    assert client.get(HOST + "/admin/stats").status_code == 403


def test_guest_web_session_follows_invite_ownership_and_revocation(client, manual, user_auth_headers):
    keys = key_headers()
    pending = submit_guest(client, manual, keys).json()
    path = f"/barathons/admissions/{pending['id']}"
    wait = client.post(path + "/ws-ticket", headers=keys).json()["ticket"]
    waiting_url = f"/ws/admissions/{pending['id']}?ticket={wait}"
    with client.websocket_connect(waiting_url, headers=dict(ORIGIN)) as waiting:
        denied(client.websocket_connect(waiting_url, headers=dict(ORIGIN)))
        assert client.post(HOST + path + "/web-session", headers={**keys, **ORIGIN}).status_code == 409
        approved = client.post(decision_path(manual, pending["id"]), headers=user_auth_headers, json={"decision": "approve"})
        assert approved.status_code == 200
        assert waiting.receive_json()["type"] == "ADMISSION_STATUS_CHANGED"
    assert client.post(HOST + path + "/web-session", headers=keys).status_code == 403
    assert client.post(HOST + path + "/web-session", headers={**key_headers(), **ORIGIN}).status_code == 404
    mobile_bearer = client.post(path + "/session", headers=keys).json()["access_token"]

    login = client.post(HOST + path + "/web-session", headers={**keys, **ORIGIN})
    assert login.status_code == 200 and login.json()["user"]["is_guest"]
    resumed = client.post(HOST + path + "/web-session", headers={**keys, **ORIGIN})
    assert resumed.json() == login.json() and "set-cookie" not in resumed.headers
    guest_id = login.json()["user"]["id"]
    headers = csrf(login)
    spoof_mobile_headers = {
        **headers,
        "User-Agent": "PubRush-Mobile/1.0",
        "X-Auth-Mode": "bearer",
        "X-Client-Platform": "ios",
    }
    assert client.get(HOST + f"/barathons/{manual.id}").status_code == 200
    assert client.post(HOST + "/barathons", headers=spoof_mobile_headers, json={
        "name": "Guest creation", "start_datetime": "2030-01-01T20:00:00Z",
        "end_datetime": "2030-01-01T22:00:00Z",
        "travel_time_between_bars_minutes": 10, "max_time_in_bar_minutes": 45,
    }).status_code == 403
    assert client.delete(HOST + "/me", headers=spoof_mobile_headers).status_code == 403
    assert client.put(HOST + "/me", headers=spoof_mobile_headers, json={"username": "NotAllowed"}).status_code == 403
    assert client.post(HOST + "/change-password", headers=spoof_mobile_headers, json={
        "old_password": "password123", "new_password": "updated-password123",
    }).status_code == 403
    assert client.delete(
        HOST + "/me", headers={**headers, "Authorization": f"Bearer {mobile_bearer}"},
    ).status_code == 401
    assert client.get(HOST + "/auth/session").status_code == 200
    assert client.post(HOST + "/auth/ws-ticket", headers=headers, json={"scope": "barathon", "barathon_id": 999}).status_code == 403
    with connect(client, f"/ws/barathons/{manual.id}", issue(client, headers, manual.id)) as current:
        assert client.delete(f"/barathons/{manual.id}/participants/{guest_id}", headers=user_auth_headers).status_code == 200
        with pytest.raises(WebSocketDisconnect) as closed:
            current.receive_json()
        assert closed.value.code == 1008
    assert client.get(HOST + "/me").status_code == 401
    assert client.post(HOST + path + "/web-session", headers={**keys, **ORIGIN}).status_code == 409


def test_mobile_bearer_guest_profile_and_deletion_preserved(client, db_session, manual, user_auth_headers):
    # Approved admission recovered via legacy mobile Bearer JWT keeps PUT /me and DELETE /me,
    # even if a web_session row also exists (cascaded cleanly on account deletion).
    keys = key_headers()
    pending = submit_guest(client, manual, keys, name="MobileGuest").json()
    path = f"/barathons/admissions/{pending['id']}"
    assert client.post(decision_path(manual, pending["id"]), headers=user_auth_headers, json={"decision": "approve"}).status_code == 200
    mobile_bearer = client.post(path + "/session", headers=keys).json()["access_token"]
    web_login = client.post(HOST + path + "/web-session", headers={**keys, **ORIGIN})
    assert web_login.status_code == 200
    guest_id = web_login.json()["user"]["id"]
    issue(client, csrf(web_login))
    web_secret = client.cookies.pop(web_auth.COOKIE_NAME)

    bearer_headers = {"Authorization": f"Bearer {mobile_bearer}"}
    updated = client.put("/me", headers=bearer_headers, json={"username": "MobileGuestRenamed"})
    assert updated.status_code == 200 and updated.json()["username"] == "MobileGuestRenamed"
    deleted = client.delete("/me", headers=bearer_headers)
    assert deleted.status_code == 200
    assert db_session.get(User, guest_id) is None
    assert db_session.scalar(select(WebSession.digest)) is None
    assert db_session.scalar(select(WsTicket.digest)) is None
    assert client.get(HOST + "/auth/session", headers={"Cookie": f"{web_auth.COOKIE_NAME}={web_secret}"}).status_code == 401

    # Historical open_code mobile guest via /barathons/join-guest keeps PUT /me and DELETE /me.
    manual.invitation_mode = "open_code"
    db_session.commit()
    open_guest = client.post("/barathons/join-guest", json={"join_code": manual.join_code, "username": "LegacyOpenGuest"})
    assert open_guest.status_code == 201
    open_headers = {"Authorization": f"Bearer {open_guest.json()['access_token']}"}
    assert client.put("/me", headers=open_headers, json={"username": "LegacyOpenRenamed"}).status_code == 200
    assert client.delete("/me", headers=open_headers).status_code == 200


def test_postgres_engine_revision_and_fk_cascades(db_session):
    if not os.getenv("WEB_AUTH_PG_TEST_URL"):
        pytest.skip("Set WEB_AUTH_PG_TEST_URL to verify PostgreSQL engine, Alembic revision, and FK cascades.")
    assert db_session.get_bind().dialect.name == "postgresql"
    version_num = int(db_session.execute(text("SELECT current_setting('server_version_num')::int")).scalar_one())
    assert version_num >= 150000
    if os.getenv("WEB_AUTH_REQUIRE_PG15") == "1":
        assert 150000 <= version_num < 160000
    assert db_session.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "f6b2a9c8d401"
    fk_rows = db_session.execute(text(
        "SELECT rel.relname, ref.relname, c.confdeltype "
        "FROM pg_constraint c "
        "JOIN pg_class rel ON rel.oid = c.conrelid "
        "JOIN pg_class ref ON ref.oid = c.confrelid "
        "WHERE c.contype = 'f' "
        "AND rel.relnamespace = current_schema()::regnamespace "
        "AND rel.relname IN ('web_sessions', 'ws_tickets', 'beta_invitations') "
        "ORDER BY 1, 2"
    )).all()
    assert {(str(r[0]), str(r[1]), str(r[2])) for r in fk_rows} == {
        ("beta_invitations", "users", "n"),
        ("web_sessions", "barathon_participants", "c"),
        ("web_sessions", "users", "c"),
        ("ws_tickets", "barathon_join_requests", "c"),
        ("ws_tickets", "web_sessions", "c"),
    }


def test_logging_redacts_new_credentials():
    secret = "X" * 43
    csrf_value = "b" * 64
    logs = SensitiveDataFilter.redact(
        f"Cookie: {web_auth.COOKIE_NAME}={secret} X-CSRF-Token: {csrf_value} "
        f"Sec-WebSocket-Protocol: pubrush.v1, ticket.{secret} ['pubrush.v1', 'ticket.{secret}'] ?ticket={secret}"
    )
    assert secret not in logs and csrf_value not in logs


@pytest.mark.parametrize("mode", ["open_code", "manual_approval", "closed"])
def test_member_web_planning(client, test_user, test_user_2, user_auth_headers, mode):
    login = sign_in(client, test_user)
    headers = csrf(login)
    payload = {
        "name": "Planning web",
        "start_datetime": "2030-06-15T20:00:00Z",
        "end_datetime": "2030-06-15T21:40:00Z",
        "max_time_in_bar_minutes": 45,
        "travel_time_between_bars_minutes": 10,
        "invitation_mode": mode,
        "stops": [
            {"name": "Second", "latitude": 47.4, "longitude": 0.7, "stop_order": 1},
            {"name": "First", "latitude": 47.39, "longitude": 0.69, "stop_order": 2},
        ],
    }
    assert client.post(HOST + "/barathons", headers=ORIGIN, json=payload).status_code == 403
    response = client.post(HOST + "/barathons", headers=headers, json=payload)
    assert response.status_code == 201
    detail = response.json()
    assert detail["invitation_mode"] == mode
    assert detail["join_code"]
    assert detail["created_by_user_id"] == test_user.id
    path = f"/barathons/{detail['id']}"
    updated = client.patch(HOST + path + "/start-datetime", headers=headers, json={
        "start_datetime": "2030-06-16T23:00:00+02:00",
    })
    assert updated.status_code == 200
    assert updated.json()["start_datetime"] == "2030-06-16T21:00:00"
    assert updated.json()["end_datetime"] == "2030-06-16T22:40:00"
    first_stop = updated.json()["stops"][0]["id"]
    venue = {"name": "Replacement", "latitude": 47.42, "longitude": 0.71}
    assert client.post(HOST + path + f"/stops/{first_stop}/replace?planned_only=true",
                       headers=headers, json={**venue, "reason": "planning"}).status_code == 200
    assert client.post(HOST + path + "/stops/add?planned_only=true", headers=headers,
                       json={**venue, "position": "at_end"}).status_code == 201
    latest = client.get(HOST + path).json()
    assert len(latest["stops"]) == 3
    assert latest["end_datetime"] == "2030-06-16T23:35:00"
    client.cookies.clear()
    mobile = client.get(path, headers=user_auth_headers)
    assert mobile.status_code == 200
    assert mobile.json() == latest
    outsider = sign_in(client, test_user_2, password="password456")
    assert client.get(HOST + path).status_code == 403
    assert client.patch(HOST + path + "/start-datetime", headers=csrf(outsider), json={
        "start_datetime": "2030-07-01T20:00:00Z",
    }).status_code == 403
    assert client.post(HOST + path + "/stops/add?planned_only=true", headers=csrf(outsider),
                       json={**venue, "position": "at_end"}).status_code == 403
    client.cookies.clear()
    assert client.post(path + "/start", headers=user_auth_headers).status_code == 200
    owner = sign_in(client, test_user)
    assert client.post(HOST + path + "/stops/add?planned_only=true", headers=csrf(owner),
                       json={**venue, "position": "at_end"}).status_code == 409
    assert client.post(HOST + path + f"/stops/{first_stop}/replace?planned_only=true",
                       headers=csrf(owner), json={**venue, "reason": "planning"}).status_code == 409


def test_active_web_and_mobile_same_server_state(client, test_user, test_user_2, user_auth_headers, user_2_auth_headers):
    login = sign_in(client, test_user)
    headers = csrf(login)
    payload = {
        "name": "Active cross-client", "start_datetime": "2030-06-15T20:00:00Z",
        "end_datetime": "2030-06-15T22:00:00Z", "max_time_in_bar_minutes": 45,
        "travel_time_between_bars_minutes": 10, "participant_user_ids": [test_user_2.id],
        "stops": [{"name": name, "latitude": 43.6, "longitude": 1.44, "stop_order": i}
                  for i, name in enumerate(["First", "Second"], 1)],
    }
    created = client.post(HOST + "/barathons", headers=headers, json=payload).json()
    path = f"/barathons/{created['id']}"
    first, second = sorted(created["stops"], key=lambda stop: stop["stop_order"])
    assert client.post(HOST + path + "/start", headers=ORIGIN).status_code == 403
    assert client.post(HOST + path + "/start", headers=headers).status_code == 200
    assert client.patch(HOST + path + f"/participants/{test_user_2.id}/role", headers=headers, json={"role": "co_host"}).status_code == 200
    assert client.post(HOST + path + f"/stops/{first['id']}/timer", headers=headers, json={"action": "start", "version": 0}).status_code == 204
    client.cookies.clear()
    mobile = client.get(path, headers=user_2_auth_headers).json()
    assert mobile["stop_timer"]["stop_id"] == first["id"]
    timer = path + f"/stops/{first['id']}/timer"
    assert client.post(timer, headers=user_2_auth_headers, json={"action": "pause", "version": 1}).status_code == 204
    step = path + f"/next-step?expected_stop_id={first['id']}"
    assert client.post(step, headers=user_2_auth_headers).status_code == 200
    login = sign_in(client, test_user)
    headers = csrf(login)
    assert client.post(HOST + step, headers=headers).status_code == 409
    assert client.get(HOST + path).json()["stop_timer"]["stop_id"] == second["id"]
    assert client.patch(HOST + path + f"/participants/{test_user_2.id}/role", headers=headers, json={"role": "participant"}).status_code == 200
    client.cookies.clear()
    assert client.post(path + f"/next-step?expected_stop_id={second['id']}", headers=user_2_auth_headers).status_code == 403
    login = sign_in(client, test_user)
    assert client.post(HOST + path + "/finish", headers=csrf(login)).status_code == 200
    assert client.get(HOST + path).json()["status"] == "completed"

@pytest.mark.parametrize("terminal", ["stop", "finish"])
def test_collective_end_permissions_cookie_and_bearer(
    terminal, client, db_session, manual, test_user, test_user_2, test_roles, user_auth_headers, user_2_auth_headers,
):
    path = f"/barathons/{manual.id}"
    stop_id = manual.stops[0].id
    end = f"{path}/{terminal}?complete_stop_id={stop_id}"
    db_session.add(BarathonParticipant(barathon_id=manual.id, user_id=test_user_2.id, role="participant"))
    db_session.commit()
    pending_key = key_headers()
    pending = submit_guest(client, manual, pending_key).json()
    key = key_headers()
    guest = submit_guest(client, manual, key).json()
    assert client.post(decision_path(manual, guest["id"]), headers=user_auth_headers,
                       json={"decision": "approve"}).status_code == 200
    guest_path = f"/barathons/admissions/{guest['id']}"
    guest_token = client.post(guest_path + "/session", headers=key).json()["access_token"]
    guest_login = client.post(HOST + guest_path + "/web-session", headers={**key, **ORIGIN})
    assert guest_login.status_code == 200
    # Even a guest assigned Capitaine cannot terminate collectively.
    db_session.add(BarathonParticipantRole(barathon_id=manual.id, user_id=guest_login.json()["user"]["id"],
                                           role_id=test_roles[0].id))
    db_session.commit()
    owner_before = client.get(path, headers=user_auth_headers).json()
    assert owner_before["can_end"] is True
    assert client.get(HOST + path).json()["can_end"] is False
    assert client.post(HOST + end, headers=csrf(guest_login)).status_code == 403
    assert client.post(end, headers={"Authorization": f"Bearer {guest_token}"}).status_code == 403
    client.cookies.clear()
    login = sign_in(client, test_user_2, password="password456")
    role_path = f"{path}/participants/{test_user_2.id}/role"
    for role in ("participant", "co_host", "participant"):
        assert client.patch(role_path, headers=user_auth_headers, json={"role": role}).status_code == 200
        assert client.get(HOST + path).json()["can_end"] is False
        assert client.get(path + "/active-view", headers=user_2_auth_headers).json()["can_end"] is False
        assert client.post(HOST + end, headers=csrf(login)).status_code == 403
        assert client.post(end, headers=user_2_auth_headers).status_code == 403
    after = client.get(path, headers=user_auth_headers).json()
    for field in ("status", "ended_at", "stops"):
        assert after[field] == owner_before[field]
    assert client.get(f"/barathons/admissions/{pending['id']}", headers=pending_key).json()["status"] == "pending"
    client.cookies.clear()
    owner = sign_in(client, test_user)
    assert client.post(HOST + end, headers=csrf(owner)).status_code == 200
    final = client.get(HOST + path).json()
    assert final["status"] == ("stopped" if terminal == "stop" else "completed")
    assert final["ended_at"] and final["stops"][0]["is_completed"]
    assert client.get(f"/barathons/admissions/{pending['id']}", headers=pending_key).json()["status"] == "cancelled"
