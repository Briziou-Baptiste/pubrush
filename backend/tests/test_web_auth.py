from datetime import timedelta

import pytest
from sqlalchemy import select, update
from starlette.websockets import WebSocketDisconnect

from app.core.lifespan import revalidate_web_sessions
from app.core.logging_filter import SensitiveDataFilter
from app.models import PasswordResetToken, WebSession, WsTicket, utc_now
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
    assert "access_token" in client.post(path + "/session", headers=keys).json()

    login = client.post(HOST + path + "/web-session", headers={**keys, **ORIGIN})
    assert login.status_code == 200 and login.json()["user"]["is_guest"]
    resumed = client.post(HOST + path + "/web-session", headers={**keys, **ORIGIN})
    assert resumed.json() == login.json() and "set-cookie" not in resumed.headers
    guest_id = login.json()["user"]["id"]
    headers = csrf(login)
    assert client.get(HOST + f"/barathons/{manual.id}").status_code == 200
    assert client.delete(HOST + "/me", headers=headers).status_code == 403
    assert client.put(HOST + "/me", headers=headers, json={"username": "NotAllowed"}).status_code == 403
    assert client.post(HOST + "/change-password", headers=headers, json={
        "old_password": "password123", "new_password": "updated-password123",
    }).status_code == 403
    assert client.get(HOST + "/auth/session").status_code == 200
    assert client.post(HOST + "/auth/ws-ticket", headers=headers, json={"scope": "barathon", "barathon_id": 999}).status_code == 403
    with connect(client, f"/ws/barathons/{manual.id}", issue(client, headers, manual.id)) as current:
        assert client.delete(f"/barathons/{manual.id}/participants/{guest_id}", headers=user_auth_headers).status_code == 200
        with pytest.raises(WebSocketDisconnect) as closed:
            current.receive_json()
        assert closed.value.code == 1008
    assert client.get(HOST + "/me").status_code == 401
    assert client.post(HOST + path + "/web-session", headers={**keys, **ORIGIN}).status_code == 409


def test_logging_redacts_new_credentials():
    secret = "X" * 43
    csrf_value = "b" * 64
    logs = SensitiveDataFilter.redact(
        f"Cookie: {web_auth.COOKIE_NAME}={secret} X-CSRF-Token: {csrf_value} "
        f"Sec-WebSocket-Protocol: pubrush.v1, ticket.{secret} ['pubrush.v1', 'ticket.{secret}'] ?ticket={secret}"
    )
    assert secret not in logs and csrf_value not in logs
