import asyncio
from datetime import datetime, timedelta

import pytest
from sqlalchemy import select, func, text
from starlette.websockets import WebSocketDisconnect

from app.models import BarathonParticipant, BetaInvitation, PasswordResetToken, User, WebSession, WsTicket, utc_now
from app.services import web_auth
from app.security import create_access_token
from app.services.barathon_service import get_barathon_participant_info
from app.websocket.registry import ws_manager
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
    issued = response.json()
    for key in ("created_at", "expires_at"):
        parsed = datetime.fromisoformat(issued[key].replace("Z", "+00:00"))
        assert parsed.utcoffset() == timedelta(0)
    return issued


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
    assert client.post(f"{PATH}/{stored.id}/revoke", headers=admin_auth_headers).status_code == 409
    assert client.post("/login", json={"email": "betauser@example.com", "password": "password123"}).status_code == 200
    assert db_session.get(BetaInvitation, stored.id).revoked_at is None
    assert client.get("/me", headers=user_auth_headers).status_code == 200
    monkeypatch.setenv("BETA_INVITE_ONLY", "false")
    assert client.get("/register").json() == {"beta_invite_only": False}
    assert client.post("/register", json=payload("publicuser")).status_code == 201
    monkeypatch.delenv("BETA_INVITE_ONLY")
    monkeypatch.setenv("ENVIRONMENT", "development")
    assert client.get("/register").json() == {"beta_invite_only": False}
    monkeypatch.setenv("ENVIRONMENT", "production")
    assert client.get("/register").json() == {"beta_invite_only": True}


def test_expiration_and_revocation(client, db_session, admin_auth_headers):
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


@pytest.mark.parametrize("deletion", ["self", "admin"])
def test_account_deletion_preserves_invitation_and_cascades(client, db_session, admin_auth_headers, deletion):
    used = invite(client, admin_auth_headers)
    member = client.post("/register", json=payload("deleted", used["code"])).json()
    login = client.post(HOST + "/auth/login", headers=ORIGIN, json={"email": member["email"], "password": "password123"})
    assert login.status_code == 200
    ticket = issue(client, csrf(login))
    assert db_session.scalar(select(func.count(WebSession.digest))) == 1
    assert db_session.scalar(select(func.count(WsTicket.digest))) == 1
    consumed_at = db_session.get(BetaInvitation, used["id"]).used_at
    if deletion == "self":
        assert client.delete(HOST + "/me", headers=csrf(login)).status_code == 200
    else:
        client.cookies.clear()
        assert client.delete(f"/admin/users/{member['id']}", headers=admin_auth_headers).status_code == 200
    db_session.expire_all()
    invitation = db_session.get(BetaInvitation, used["id"])
    assert consumed_at is not None and invitation.user_id is None and invitation.used_at == consumed_at
    assert db_session.scalar(select(func.count(WebSession.digest))) == 0
    assert db_session.scalar(select(func.count(WsTicket.digest))) == 0
    assert db_session.get(WsTicket, web_auth.digest(ticket)) is None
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
    db_session.add(BarathonParticipant(barathon_id=room.id, user_id=test_user_2.id, role="participant"))
    db_session.commit()
    observer_token = create_access_token({"sub": str(test_user_2.id)})
    with client.websocket_connect(f"/ws/barathons/{room.id}?token={observer_token}", headers={"Cookie": ""}) as observer:
        with connect(client, "/ws/me", me_ticket) as web_me, connect(client, f"/ws/barathons/{room.id}", room_ticket) as web_room:
            with client.websocket_connect(f"/ws/me?token={native}", headers={"Cookie": ""}) as mobile_me, \
                 client.websocket_connect(f"/ws/barathons/{room.id}?token={native}", headers={"Cookie": ""}) as mobile_room:
                for socket in (web_me, web_room, mobile_me, mobile_room):
                    socket.send_json({"type": "PING"})
                    assert socket.receive_json()["type"] == "PONG"
                mobile_room.send_json({"type": "UPDATE_LOCATION", "latitude": 43.6, "longitude": 1.44})
                for socket in (observer, web_room, mobile_room):
                    event = socket.receive_json()
                    assert event["type"] == "FRIEND_LOCATION_UPDATE" and event["payload"]["user_id"] == test_user.id
                assert ws_manager.get_barathon_locations(room.id)
                assert client.post(f"/admin/users/{test_user.id}/revoke-access", headers={**native_headers, "Cookie": ""}).status_code == 403
                assert client.post(f"/admin/users/{test_user.id}/revoke-access", headers={**admin_auth_headers, "Cookie": ""}).status_code == 204
                assert observer.receive_json() == {"type": "FRIEND_LOCATION_EXPIRED", "barathon_id": room.id, "payload": {"user_id": test_user.id}}
                assert ws_manager.get_barathon_locations(room.id) == []
                assert asyncio.run(get_barathon_participant_info(room.id, test_user.id)) == ("started", False)
                for socket in (web_me, web_room, mobile_me, mobile_room):
                    with pytest.raises(WebSocketDisconnect) as closed:
                        socket.receive_json()
                    assert closed.value.code == 1008
                observer.send_json({"type": "PING"})
                assert observer.receive_json()["type"] == "PONG"
    db_session.expire_all()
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


@pytest.mark.parametrize("invalid", ["", "yes", "0", "invalid"])
def test_invalid_beta_config_fails_closed(client, db_session, monkeypatch, invalid):
    monkeypatch.setenv("BETA_INVITE_ONLY", invalid)
    for response in (client.get("/register"), client.post("/register", json=payload("noaccount"))):
        assert response.status_code == 503
        assert response.headers["X-Error-Code"] == "BETA_CONFIGURATION_INVALID"
        assert response.headers["cache-control"] == "no-store"
    assert db_session.scalar(select(func.count(User.id))) == 0


def test_revoked_password_reset_is_indistinguishable_and_burns_existing_token(client, db_session, test_user, admin_auth_headers, monkeypatch):
    sent = []
    monkeypatch.setattr("app.main.send_reset_code_email", lambda email, code: sent.append((email, code)))
    address = {"email": test_user.email}
    requested = client.post("/forgot-password/request", json=address)
    assert requested.status_code == 200 and len(sent) == 1
    token = sent[0][1]
    password_hash = test_user.password_hash
    assert client.post(f"/admin/users/{test_user.id}/revoke-access", headers=admin_auth_headers).status_code == 204
    assert db_session.scalar(select(func.count(PasswordResetToken.id))) == 0
    missing_address = {"email": "missing@example.com"}
    for target in (address, missing_address):
        assert client.post("/forgot-password/request", json=target).json() == requested.json()
    assert len(sent) == 1
    # Even a stale token cannot change a revoked account's password.
    db_session.add(PasswordResetToken(email=test_user.email, token=token, expires_at=utc_now() + timedelta(minutes=5)))
    db_session.commit()
    stale = client.post("/forgot-password/reset", json={**address, "code": token, "new_password": "replacement123"})
    unknown = client.post("/forgot-password/reset", json={**missing_address, "code": token, "new_password": "replacement123"})
    assert stale.status_code == unknown.status_code == 400
    assert stale.json() == unknown.json()
    db_session.expire_all()
    assert db_session.get(User, test_user.id).password_hash == password_hash


def test_beta_postgres_schema_constraints(db_session):
    import os
    if not os.getenv("WEB_AUTH_PG_TEST_URL"):
        pytest.skip("Dedicated PostgreSQL schema required")
    assert db_session.get_bind().dialect.name == "postgresql"
    version = int(db_session.execute(text("SHOW server_version_num")).scalar_one())
    assert version >= 150000
    if os.getenv("WEB_AUTH_REQUIRE_PG15") == "1":
        assert 150000 <= version < 160000
    assert db_session.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "f6b2a9c8d401"
    constraints = db_session.execute(text("""
        SELECT contype, confdeltype FROM pg_constraint
        WHERE conrelid = 'beta_invitations'::regclass
    """)).all()
    assert {row[0] for row in constraints} >= {"p", "u", "f"}
    assert ("f", "n") in {tuple(row) for row in constraints}
    print(f"PostgreSQL server_version_num={version}; beta migration f6b2a9c8d401; primary, unique and FK SET NULL verified")
