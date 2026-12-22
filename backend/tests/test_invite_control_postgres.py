"""Exercise the additive migration and admissions with separate PostgreSQL connections."""

import asyncio
import os
import secrets
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from datetime import timedelta
from pathlib import Path
from threading import Barrier, Event
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from fastapi import HTTPException, Request, Response
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.engine import make_url
from sqlalchemy.orm import Session

from app.api.routes.admissions import (
    AdmissionSubmit, Decision, DelegationUpdate, InvitationUpdate, cancel_admission, decide_admission,
    submit_admission, update_delegation, update_invitation,
)
from app.models import Barathon, BarathonJoinRequest, BarathonParticipant, User, WebSession, WsTicket, utc_now
from app.services import admission_service as admissions, web_auth

ROOT = Path(__file__).resolve().parents[1]


def add_barathon(db, mode="manual_approval"):
    creator = User(email=f"{uuid4().hex}@example.test", username=uuid4().hex, password_hash="fixture")
    db.add(creator)
    db.flush()
    barathon = Barathon(
        name="Admission PostgreSQL", start_datetime=utc_now(), end_datetime=utc_now() + timedelta(hours=1),
        created_by_user_id=creator.id, invitation_mode=mode, join_code=uuid4().hex[:12].upper(),
        status="started", has_started=True, max_time_in_bar_minutes=15, travel_time_between_bars_minutes=5,
    )
    db.add(barathon)
    db.flush()
    db.add(BarathonParticipant(barathon_id=barathon.id, user_id=creator.id, role="creator"))
    return barathon, creator


@pytest.fixture
def postgres_invites(monkeypatch):
    address = os.getenv("INVITE_PG_TEST_URL")
    if not address:
        pytest.skip("Set INVITE_PG_TEST_URL (PostgreSQL 15 dedicated to invitation tests).")
    url = make_url(address)
    assert url.drivername == "postgresql+psycopg"
    assert (url.database, url.username) == ("pubrush_invite_control_ci", "invite_control_ci")
    service_target = url.host == "postgres" and url.port == 5432 and not url.query
    socket_target = url.host is None and set(url.query) == {"host"} and (
        str(url.query["host"]).startswith("/tmp/pubrush-invite-pg.")
    )
    assert service_target or socket_target
    for name in tuple(os.environ):
        if name.startswith("PG"):
            monkeypatch.delenv(name)
    schema = "invite_" + uuid4().hex
    control = create_engine(url, connect_args={"connect_timeout": 5})
    with control.begin() as conn:
        version = int(conn.execute(text("SHOW server_version_num")).scalar_one())
        assert 150000 <= version < 160000 if service_target else version >= 150000
        assert conn.execute(text("SELECT current_database(), current_user")).one() == (
            "pubrush_invite_control_ci", "invite_control_ci",
        )
        conn.execute(text(f"CREATE SCHEMA {schema}"))
    options = f"-c search_path={schema} -c lock_timeout=5000"
    engine = create_engine(url, connect_args={"connect_timeout": 5, "options": options})
    monkeypatch.setenv("PGOPTIONS", options)
    # Alembic's ConfigParser expects literal percent signs to be escaped.
    monkeypatch.setenv("DATABASE_URL", url.render_as_string(hide_password=False).replace("%", "%%"))
    cfg = Config(str(ROOT / "alembic.ini"))
    cfg.set_main_option("script_location", str(ROOT / "alembic"))
    cfg.attributes["configure_logger"] = False
    try:
        # The schema is unique to this test. All DDL and data writes stay inside it.
        command.upgrade(cfg, "d5a4a8f4e671")
        with engine.begin() as conn:
            assert conn.execute(text("SELECT current_schema()")).scalar_one() == schema
            owner_id = conn.execute(text(
                "INSERT INTO users (username,email,password_hash) VALUES ('legacy','legacy@example.test','fixture') "
                "RETURNING id"
            )).scalar_one()
            barathon_id = conn.execute(text(
                "INSERT INTO barathons (name,start_datetime,max_time_in_bar_minutes,travel_time_between_bars_minutes,"
                "created_by_user_id,join_code,created_at,updated_at) VALUES "
                "('legacy', now(), 30, 5, :owner, 'RUSH-OLD', now(), now()) RETURNING id"
            ), {"owner": owner_id}).scalar_one()
            conn.execute(text(
                "INSERT INTO barathon_participants (barathon_id,user_id,role,joined_at) "
                "VALUES (:bid,:owner,'creator',now())"
            ), {"bid": barathon_id, "owner": owner_id})
        command.upgrade(cfg, "f2d18a7c9b31")
        command.upgrade(cfg, "head")
        yield engine, barathon_id
    finally:
        engine.dispose()
        with control.begin() as conn:
            conn.execute(text(f"DROP SCHEMA {schema} CASCADE"))
        control.dispose()


def submit_on_db(db, code, key, username="Concurrent"):
    response = Response()
    request = Request({"type": "http", "headers": [], "client": ("127.0.0.1", 42)})
    state = asyncio.run(submit_admission(
        AdmissionSubmit(join_code=code, username=username), request, response, key=key, user=None, db=db,
    ))
    return response.status_code, state


def test_postgres_migration_preserves_code_and_old_participant(postgres_invites):
    engine, old_id = postgres_invites
    with Session(engine) as db:
        assert db.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "f6b2a9c8d401"
        old = db.get(Barathon, old_id)
        assert (old.invitation_mode, old.join_code, old.invitation_revision) == ("open_code", "RUSH-OLD", 0)
        assert [p.user.username for p in old.participants] == ["legacy"]
        assert db.scalar(select(func.count(BarathonJoinRequest.id))) == 0


def test_postgres_simultaneous_open_retries_commit_one_guest_and_membership(postgres_invites):
    engine, _ = postgres_invites
    with Session(engine) as db:
        barathon, _ = add_barathon(db, mode="open_code")
        code, barathon_id = barathon.join_code, barathon.id
        db.commit()

    ready = Barrier(2, timeout=5)
    key = secrets.token_urlsafe(32)

    def join():
        with Session(engine) as db:
            ready.wait()
            status, state = submit_on_db(db, code, key)
            return status, state.id

    with ThreadPoolExecutor(max_workers=2) as workers:
        futures = [workers.submit(join), workers.submit(join)]
        results = [future.result(timeout=12) for future in futures]
    assert sorted(status for status, _ in results) == [200, 201]
    assert results[0][1] == results[1][1]
    with Session(engine) as db:
        assert db.scalar(select(func.count(BarathonJoinRequest.id)).where(
            BarathonJoinRequest.barathon_id == barathon_id,
        )) == 1
        assert db.scalar(select(func.count(User.id)).where(User.is_guest.is_(True))) == 1
        assert db.scalar(select(func.count(BarathonParticipant.id)).where(
            BarathonParticipant.barathon_id == barathon_id,
        )) == 2


@pytest.mark.parametrize("opposing_action", ["reject", "cancel", "closed"])
def test_postgres_approval_and_competing_transition_serialize(postgres_invites, opposing_action):
    engine, _ = postgres_invites
    key = secrets.token_urlsafe(32)
    with Session(engine) as db:
        barathon, creator = add_barathon(db)
        barathon_id, creator_id, code = barathon.id, creator.id, barathon.join_code
        db.commit()
        _, pending = submit_on_db(db, code, key)
    ready = Barrier(2, timeout=5)

    def transition(action):
        with Session(engine) as db:
            owner = db.get(User, creator_id)
            ready.wait()
            try:
                if action == "cancel":
                    return asyncio.run(cancel_admission(pending.id, key=key, user=None, db=db)).status
                if action == "closed":
                    asyncio.run(update_invitation(
                        barathon_id, InvitationUpdate(mode="closed", revision=0), db=db, user=owner,
                    ))
                    return "closed"
                return asyncio.run(decide_admission(
                    barathon_id, pending.id, Decision(decision=action), db=db, user=owner,
                )).status
            except HTTPException as exc:
                assert exc.status_code == 409
                return "conflict"

    with ThreadPoolExecutor(max_workers=2) as workers:
        approval = workers.submit(transition, "approve")
        competitor = workers.submit(transition, opposing_action)
        outcome = approval.result(timeout=12), competitor.result(timeout=12)
    if opposing_action == "closed":
        assert outcome in (("approved", "closed"), ("conflict", "closed"))
    else:
        expected = "rejected" if opposing_action == "reject" else "cancelled"
        assert outcome in (("approved", "conflict"), ("conflict", expected))
    with Session(engine) as db:
        row = db.get(BarathonJoinRequest, pending.id)
        assert (row.participant_id is not None) == (outcome[0] == "approved")
        assert db.scalar(select(func.count(BarathonParticipant.id)).where(
            BarathonParticipant.barathon_id == barathon_id,
        )) == (2 if outcome[0] == "approved" else 1)


def test_postgres_rollback_keeps_pending_and_defers_second_worker(postgres_invites):
    engine, _ = postgres_invites
    key = secrets.token_urlsafe(32)
    with Session(engine) as db:
        barathon, creator = add_barathon(db)
        barathon_id, owner_id, code = barathon.id, creator.id, barathon.join_code
        db.commit()
        _, pending = submit_on_db(db, code, key)
    starting = Event()

    def cancel():
        with Session(engine) as db:
            starting.set()
            return asyncio.run(cancel_admission(pending.id, key=key, user=None, db=db)).status

    with ThreadPoolExecutor(max_workers=1) as worker, Session(engine) as tx:
        locked = admissions.lock_barathon(tx, barathon_id)
        pending_row = admissions.get_request(tx, pending.id)
        admissions.approve_request(tx, locked, pending_row, actor_id=owner_id)
        tx.flush()
        losing = worker.submit(cancel)
        assert starting.wait(5)
        with pytest.raises(TimeoutError):
            losing.result(timeout=0.15)
        tx.rollback()
        assert losing.result(timeout=8) == "cancelled"
    with Session(engine) as db:
        assert db.scalar(select(func.count(User.id)).where(User.is_guest.is_(True))) == 0


def test_postgres_demotion_winning_lock_prevents_in_flight_co_host_approval(postgres_invites):
    engine, _ = postgres_invites
    key = secrets.token_urlsafe(32)
    with Session(engine) as db:
        barathon, creator = add_barathon(db)
        co_host = User(email=f"{uuid4().hex}@example.test", username=uuid4().hex, password_hash="fixture")
        db.add(co_host)
        db.flush()
        db.add(BarathonParticipant(barathon_id=barathon.id, user_id=co_host.id, role="co_host"))
        barathon_id, owner_id, co_host_id, code = barathon.id, creator.id, co_host.id, barathon.join_code
        db.commit()
        _, pending = submit_on_db(db, code, key)
    started = Event()

    def approve():
        with Session(engine) as db:
            co_host = db.get(User, co_host_id)
            started.set()
            with pytest.raises(HTTPException) as denied:
                asyncio.run(decide_admission(
                    barathon_id, pending.id, Decision(decision="approve"), db=db, user=co_host,
                ))
            return denied.value.status_code

    with ThreadPoolExecutor(max_workers=1) as worker, Session(engine) as tx:
        admissions.lock_barathon(tx, barathon_id)
        trying = worker.submit(approve)
        assert started.wait(5)
        with pytest.raises(TimeoutError):
            trying.result(timeout=0.15)
        asyncio.run(update_delegation(
            barathon_id, co_host_id, DelegationUpdate(role="participant"), db=tx, user=tx.get(User, owner_id),
        ))
        assert trying.result(timeout=8) == 403
    with Session(engine) as db:
        assert db.get(BarathonJoinRequest, pending.id).status == "pending"
        assert db.scalar(select(func.count(User.id)).where(User.is_guest.is_(True))) == 0


def test_postgres_web_ticket_concurrent_consumption_and_session_cascade(postgres_invites):
    engine, old_id = postgres_invites
    session_digest = web_auth.digest(secrets.token_urlsafe(32))
    with Session(engine) as db:
        owner = db.get(Barathon, old_id).created_by_user_id
        db.add(WebSession(digest=session_digest, user_id=owner, expires_at=utc_now() + timedelta(hours=1)))
        db.commit()
        ticket = web_auth.issue_ticket(db, "me", session_digest=session_digest)["ticket"]
        remaining_ticket = web_auth.issue_ticket(db, "me", session_digest=session_digest)["ticket"]

    ready = Barrier(2, timeout=5)

    def consume():
        with Session(engine) as db:
            ready.wait()
            return web_auth.consume_ticket(db, ticket, "me", session_digest=session_digest)

    with ThreadPoolExecutor(max_workers=2) as workers:
        futures = [workers.submit(consume) for _ in range(2)]
        assert sorted(future.result(timeout=12) for future in futures) == [False, True]

    with Session(engine) as db:
        web_auth.revoke_user_sessions(db, owner)
        db.commit()
        assert db.get(WebSession, session_digest) is None
        assert db.get(WsTicket, web_auth.digest(remaining_ticket)) is None
        assert db.get(Barathon, old_id).join_code == "RUSH-OLD"


def test_places_daily_budget_is_atomic_durable_and_fails_closed(postgres_invites, monkeypatch):
    import json
    import subprocess
    import sys
    from unittest.mock import patch
    from app import db as database
    from app.api.routes import bars

    engine, _ = postgres_invites
    monkeypatch.setattr(database, "engine", engine)
    day = ["2026-12-18"]
    settings = dict(max_concurrent=1, rate_per_window=10, rate_window_seconds=10,
                    daily_budget=3, timeout_seconds=4, day_fn=lambda: day[0])
    start = Barrier(8, timeout=5)

    def reserve():
        budget = bars.ProviderBudget("photon", **settings)
        start.wait()
        allowed, reason = budget.try_acquire()
        if allowed:
            budget.release()
        return allowed, reason

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: reserve(), range(8)))
    assert sum(allowed for allowed, _ in results) == 3
    assert sum(reason == "daily_budget_exhausted" for _, reason in results) == 5
    with engine.connect() as conn:
        assert conn.execute(text("SELECT reservations FROM places_provider_daily_budgets WHERE provider='photon' AND utc_day='2026-12-18'")).scalar_one() == 3

    # A fresh Python process has no shared RAM state; it connects to the same migrated schema.
    command_text = '''from app.api.routes.bars import ProviderBudget
import json
b = ProviderBudget("photon", max_concurrent=1, rate_per_window=10, rate_window_seconds=10,
                   daily_budget=3, timeout_seconds=4, day_fn=lambda: "2026-12-18")
print(json.dumps(b.try_acquire()))'''
    result = subprocess.run([sys.executable, "-c", command_text], cwd=ROOT, check=True,
                            capture_output=True, text=True, timeout=15,
                            env={**os.environ, "DATABASE_URL": engine.url.render_as_string(hide_password=False)})
    assert json.loads(result.stdout.strip().splitlines()[-1]) == [False, "daily_budget_exhausted"]
    day[0] = "2026-12-19"
    next_day = bars.ProviderBudget("photon", **settings)
    assert next_day.try_acquire() == (True, "ok")
    next_day.release()

    # Simulate unavailable durable storage using only the isolated test schema.
    with engine.begin() as conn:
        conn.execute(text("ALTER TABLE places_provider_daily_budgets RENAME TO unavailable_budget"))
    try:
        with patch.object(bars, "_http_get_json") as http:
            with pytest.raises(HTTPException) as exc:
                bars.search_cities_proxy(q="Paris", current_user=None)
            assert exc.value.status_code == 429
            assert not next_day.try_acquire()[0]
            http.assert_not_called()
    finally:
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE unavailable_budget RENAME TO places_provider_daily_budgets"))


def test_ors_rolling_quota_and_public_proof_survive_midnight_restart_and_concurrency(postgres_invites, monkeypatch):
    import json
    import subprocess
    import sys
    from datetime import datetime, timezone
    from unittest.mock import patch
    from app import db as database
    from app.api.routes import bars
    from app.schemas import BarSearchResult

    engine, _ = postgres_invites
    monkeypatch.setattr(database, "engine", engine)
    venue = BarSearchResult(name="Synthetic public venue", latitude=43.6, longitude=1.44, stop_type="bar")
    bars._set_osm_public_source(venue, "N", 123, "amenity", "bar")
    bars._register_public_venues([venue])
    stamp = datetime(2026, 12, 18, 23, 59, tzinfo=timezone.utc).timestamp()
    start = Barrier(8, timeout=5)

    def reserve():
        start.wait()
        return bars.reserve_ors_call(3, 10, now=stamp)

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = list(pool.map(lambda _: reserve(), range(8)))
    assert sum(allowed for allowed, _ in results) == 3
    assert sum(reason == "daily_budget_exhausted" for _, reason in results) == 5
    assert bars.reserve_ors_call(3, 10, now=stamp+120) == (False, "daily_budget_exhausted")
    # A fresh interpreter has neither routing nor search caches and uses the same durable tables.
    code = f'''from app.api.routes.bars import RouteCoord, _verified_public_coordinates, reserve_ors_call
import json
print(json.dumps([bool(_verified_public_coordinates([RouteCoord(latitude=43.6,longitude=1.44)])), reserve_ors_call(3,10,now={stamp+120})]))'''
    result = subprocess.run([sys.executable, "-c", code], cwd=ROOT, check=True, capture_output=True, text=True,
                            timeout=15, env={**os.environ, "DATABASE_URL": engine.url.render_as_string(hide_password=False)})
    assert json.loads(result.stdout.strip().splitlines()[-1]) == [True, [False, "daily_budget_exhausted"]]
    assert bars.reserve_ors_call(3, 1, now=stamp+86401) == (True, "ok")
    assert bars.reserve_ors_call(3, 1, now=stamp+86402) == (False, "provider_rate_limited")
    assert bars.reserve_ors_call(3, 1, now=stamp+86462) == (True, "ok")
    # Storage loss fails closed before any ORS request even with admissible coordinates.
    with engine.begin() as conn:
        conn.execute(text("ALTER TABLE places_provider_rolling_budgets RENAME TO unavailable_rolling_budget"))
    try:
        budget = bars.PROVIDER_BUDGETS["openrouteservice"]
        budget.reset()
        assert budget.try_acquire() == (False, "budget_unavailable")
    finally:
        with engine.begin() as conn:
            conn.execute(text("ALTER TABLE unavailable_rolling_budget RENAME TO places_provider_rolling_budgets"))


def test_postgres_beta_invitation_concurrent_registration(postgres_invites, monkeypatch):
    from app.main import register
    from app.models import BetaInvitation
    from app.schemas import UserCreate
    from app.services import beta_access

    monkeypatch.setenv("BETA_INVITE_ONLY", "true")
    engine, _ = postgres_invites
    with Session(engine) as db:
        invitation, code = beta_access.create_invitation(db, 24)
        invitation_id = invitation.id
        assert db.scalar(select(User.is_active).where(User.username == "legacy")) is True
    ready = Barrier(2, timeout=5)

    def register_once(index):
        with Session(engine) as db:
            ready.wait()
            try:
                user = register(UserCreate(email=f"beta{index}@example.com", username=f"beta{index}",
                                           password="password123", beta_invite_code=code), db)
                return 201, user.id
            except HTTPException as error:
                db.rollback()
                return error.status_code, None

    with ThreadPoolExecutor(max_workers=2) as workers:
        results = list(workers.map(register_once, range(2)))
    assert sorted(status for status, _ in results) == [201, 403]
    winner = next(user_id for status, user_id in results if status == 201)
    with Session(engine) as db:
        row = db.get(BetaInvitation, invitation_id)
        assert row.user_id == winner and row.used_at is not None
        assert db.scalar(select(func.count(User.id)).where(User.username.like("beta%"))) == 1


def test_postgres_beta_revocation_wins_against_waiting_registration(postgres_invites, monkeypatch):
    from app.main import register
    from app.models import BetaInvitation, utc_now
    from app.schemas import UserCreate
    from app.services import beta_access

    monkeypatch.setenv("BETA_INVITE_ONLY", "true")
    engine, _ = postgres_invites
    with Session(engine) as db:
        invitation, code = beta_access.create_invitation(db, 24)
        invitation_id = invitation.id
    started = Event()

    def register_once():
        with Session(engine) as db:
            started.set()
            with pytest.raises(HTTPException) as rejection:
                register(UserCreate(email="late@example.com", username="latebeta", password="password123",
                                    beta_invite_code=code), db)
            return rejection.value.status_code

    with Session(engine) as db, ThreadPoolExecutor(max_workers=1) as workers:
        invitation = db.scalar(select(BetaInvitation).where(BetaInvitation.id == invitation_id).with_for_update())
        invitation.revoked_at = utc_now()
        db.flush()
        pending = workers.submit(register_once)
        assert started.wait(timeout=5)
        db.commit()
        assert pending.result(timeout=10) == 403
    with Session(engine) as db:
        assert db.get(BetaInvitation, invitation_id).used_at is None
        assert db.scalar(select(User).where(User.username == "latebeta")) is None
