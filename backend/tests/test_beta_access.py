from datetime import timedelta

import pytest
from sqlalchemy import select, func
from starlette.websockets import WebSocketDisconnect

from app.models import BetaInvitation, User, WebSession, WsTicket, utc_now
from app.services import web_auth
from test_barathon_guest_invitation import create_sample_barathon_with_code
from test_invite_control import key_headers, submit_guest, decision_path
from test_web_auth import HOST, ORIGIN, connect, csrf, denied, issue, sign_in

PATH = "/admin/beta-invitations"


@pytest.fixture(autouse=True)
def private_beta(monkeypatch):
    monkeypatch.setenv("BETA_INVITE_ONLY", "true")


def payload(name, code=None):
    return {"email": f"{name}@example.com", "username": name, "password": "password123", "beta_invite_code": code}


def invite(client, headers):
    response = client.post(PATH, headers=headers, json={"expires_in_hours": 24})
    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    return response.json()


def test_configuration_permissions_and_one_use(client, db_session, admin_auth_headers, user_auth_headers, test_user, monkeypatch):
    assert client.get("/register").json() == {"beta_invite_only": True}
    for headers, status in (({}, 401), (user_auth_headers, 403)):
        assert client.get(PATH, headers=headers).status_code == status
        assert client.post(PATH, headers=headers, json={}).status_code == status
        assert client.post(PATH + "/1/revoke", headers=headers).status_code == status
    valid = invite(client, admin_auth_headers)
    code = valid["code"]
    stored = db_session.get(BetaInvitation, valid["id"])
    assert stored.code_digest == web_auth.digest(code)
    assert code not in client.get(PATH, headers=admin_auth_headers).text
    assert stored.code_digest not in client.get(PATH, headers=admin_auth_headers).text
    for missing in (None, "wrong", "RUSH-ABC123"):
        response = client.post("/register", json=payload("denied", missing))
        assert response.status_code == 403
        assert response.headers["X-Error-Code"] == "BETA_INVITE_REQUIRED"
    # Account conflicts do not consume otherwise usable invitations.
    conflict = payload("duplicate", code)
    conflict["email"] = test_user.email
    assert client.post("/register", json=conflict).status_code == 400
    created = client.post("/register", json=payload("betauser", code))
    assert created.status_code == 201
    assert code not in created.text
    assert client.post("/register", json=payload("second", code)).status_code == 403
    db_session.expire_all()
    assert stored.used_at is not None and stored.user_id == created.json()["id"]
    assert client.get("/me", headers=user_auth_headers).status_code == 200
    monkeypatch.setenv("BETA_INVITE_ONLY", "false")
    assert client.get("/register").json() == {"beta_invite_only": False}
    assert client.post("/register", json=payload("publicuser")).status_code == 201
    monkeypatch.delenv("BETA_INVITE_ONLY")
    monkeypatch.setenv("ENVIRONMENT", "development")
    assert client.get("/register").json() == {"beta_invite_only": False}
    monkeypatch.setenv("ENVIRONMENT", "production")
    assert client.get("/register").json() == {"beta_invite_only": True}


def test_expiration_revocation_and_account_deletion(client, db_session, admin_auth_headers):
    expired = invite(client, admin_auth_headers)
    stored = db_session.get(BetaInvitation, expired["id"])
    stored.expires_at = utc_now() - timedelta(seconds=1)
    db_session.commit()
    assert client.post("/register", json=payload("expired", expired["code"])).status_code == 403
    revoked = invite(client, admin_auth_headers)
    route = f"{PATH}/{revoked['id']}/revoke"
    first = client.post(route, headers=admin_auth_headers)
    assert first.status_code == 200 and first.json()["revoked_at"]
    assert client.post(route, headers=admin_auth_headers).json() == first.json()
    assert client.post("/register", json=payload("revoked", revoked["code"])).status_code == 403
    used = invite(client, admin_auth_headers)
    member = client.post("/register", json=payload("deleted", used["code"])).json()
    assert client.delete(f"/admin/users/{member['id']}", headers=admin_auth_headers).status_code == 200
    db_session.expire_all()
    invitation = db_session.get(BetaInvitation, used["id"])
    assert invitation.user_id is None and invitation.used_at is not None
    assert client.post("/register", json=payload("reused", used["code"])).status_code == 403


def test_revoke_web_native_sessions_and_sockets(client, db_session, admin_auth_headers, test_user, test_user_2):
    # Legacy members keep their accounts and ordinary credentials in private mode.
    room = create_sample_barathon_with_code(db_session, test_user)
    native = client.post("/login", json={"email": test_user.email, "password": "password123"}).json()["access_token"]
    web = sign_in(client, test_user)
    headers = csrf(web)
    me_ticket = issue(client, headers)
    room_ticket = issue(client, headers, room.id)
    unused = issue(client, headers)
    native_headers = {"Authorization": f"Bearer {native}"}
    with connect(client, "/ws/me", me_ticket) as web_me, connect(client, f"/ws/barathons/{room.id}", room_ticket) as web_room:
        with client.websocket_connect(f"/ws/me?token={native}", headers={"Cookie": ""}) as mobile_me, \
             client.websocket_connect(f"/ws/barathons/{room.id}?token={native}", headers={"Cookie": ""}) as mobile_room:
            for socket in (web_me, web_room, mobile_me, mobile_room):
                socket.send_json({"type": "PING"})
                assert socket.receive_json()["type"] == "PONG"
            assert client.post(f"/admin/users/{test_user.id}/revoke-access", headers={**native_headers, "Cookie": ""}).status_code == 403
            assert client.post(f"/admin/users/{test_user.id}/revoke-access", headers={**admin_auth_headers, "Cookie": ""}).status_code == 204
            for socket in (web_me, web_room, mobile_me, mobile_room):
                with pytest.raises(WebSocketDisconnect) as closed:
                    socket.receive_json()
                assert closed.value.code == 1008
    assert db_session.scalar(select(func.count(WebSession.digest))) == 0
    assert db_session.scalar(select(func.count(WsTicket.digest))) == 0
    assert client.get(HOST + "/auth/session").status_code == 401
    assert client.post(HOST + "/auth/ws-ticket", headers=headers, json={"scope": "me"}).status_code == 401
    denied(connect(client, "/ws/me", unused))
    client.cookies.clear()
    assert client.get("/me", headers=native_headers).status_code == 401
    denied(client.websocket_connect(f"/ws/me?token={native}"))
    credentials = {"email": test_user.email, "password": "password123"}
    assert client.post("/login", json=credentials).status_code == 401
    assert client.post(HOST + "/auth/login", headers=ORIGIN, json=credentials).status_code == 401
    assert client.post("/login", json={"email": test_user_2.email, "password": "password456"}).status_code == 200


@pytest.mark.parametrize("mode,status_code", [("open_code", 201), ("manual_approval", 202), ("closed", 404)])
def test_guest_admission_is_independent(client, db_session, test_user, user_auth_headers, admin_auth_headers, mode, status_code):
    room = create_sample_barathon_with_code(db_session, test_user)
    room.invitation_mode = mode
    db_session.commit()
    invitation = invite(client, admin_auth_headers)
    assert client.post("/barathons/invitations/lookup", json={"join_code": invitation["code"]}).status_code in (404, 422)
    assert client.post("/register", json=payload("bad", room.join_code)).status_code == 403
    key = key_headers()
    response = submit_guest(client, room, key)
    assert response.status_code == status_code
    if mode == "manual_approval":
        assert client.post(decision_path(room, response.json()["id"]), headers=user_auth_headers, json={"decision": "approve"}).status_code == 200
    if mode != "closed":
        route = f"/barathons/admissions/{response.json()['id']}"
        native = client.post(route + "/session", headers=key)
        assert native.status_code == 200
        web = client.post(HOST + route + "/web-session", headers={**key, **ORIGIN})
        assert web.status_code == 200 and web.json()["user"]["is_guest"]
    assert db_session.get(BetaInvitation, invitation["id"]).used_at is None
