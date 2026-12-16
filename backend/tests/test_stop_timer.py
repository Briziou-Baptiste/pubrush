import json
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event
from sqlalchemy.orm import Session

from app import models
from app.api.routes import barathons
from app.db import Base, get_db
from app.main import app
from test_barathon_dynamic_stops import create_sample_barathon


def utc_ms(value):
    return int(value.replace(tzinfo=timezone.utc).timestamp() * 1000)


@pytest.fixture
def clock(monkeypatch):
    class Clock:
        now = datetime(2026, 12, 12, 19, 42, 0)
    monkeypatch.setattr(models, "utc_now", lambda: Clock.now)
    monkeypatch.setattr(barathons, "utc_now", lambda: Clock.now)
    return Clock


def timer_action(client, path, headers, action, version, **fields):
    return client.post(path, headers=headers, json={"action": action, "version": version, **fields})


def test_timer_survives_fresh_database_connection_and_late_guest(
    client, test_user, user_auth_headers, tmp_path, clock
):
    db_url = f"sqlite:///{tmp_path / 'timer.db'}"
    engine = create_engine(db_url)
    Base.metadata.create_all(engine)

    def override_get_db():
        with Session(engine) as db:
            yield db

    app.dependency_overrides[get_db] = override_get_db
    try:
        with Session(engine) as db:
            owner = models.User(
                id=test_user.id,
                email=test_user.email,
                username=test_user.username,
                password_hash=test_user.password_hash,
            )
            db.add(owner)
            db.flush()
            barathon = create_sample_barathon(db, owner)
            path = f"/barathons/{barathon.id}"
            stop_id = barathon.stops[1].id
        path_timer = f"{path}/stops/{stop_id}/timer"
        initial_time = clock.now
        assert timer_action(client, path_timer, user_auth_headers, "start", 0).status_code == 204
        clock.now += timedelta(minutes=5)
        assert timer_action(client, path_timer, user_auth_headers, "pause", 1).status_code == 204

        # No request or identity map from the original connection can provide the timer.
        engine.dispose()
        engine = create_engine(db_url)
        clock.now += timedelta(minutes=20)
        view = client.get(f"{path}/active-view", headers=user_auth_headers).json()
        assert view["stop_timer"] == {
            "stop_id": stop_id,
            "version": 2,
            "started_at_ms": utc_ms(initial_time),
            "deadline_at_ms": utc_ms(initial_time + timedelta(minutes=45)),
            "paused_at_ms": utc_ms(initial_time + timedelta(minutes=5)),
            "server_now_ms": utc_ms(clock.now),
            "duration_seconds": 2700,
        }

        reader = """
import json
import sys
from datetime import datetime
from fastapi.testclient import TestClient
from app import models
from app.main import app

path, headers, now = json.load(sys.stdin)
models.utc_now = lambda: datetime.fromisoformat(now)
result = TestClient(app).get(path, headers=headers)
result.raise_for_status()
print(json.dumps(result.json()["stop_timer"]))
"""
        restarted = subprocess.run(
            [sys.executable, "-c", reader],
            input=json.dumps([path, user_auth_headers, clock.now.isoformat()]),
            env={**os.environ, "DATABASE_URL": db_url},
            text=True,
            capture_output=True,
            check=True,
            timeout=10,
        )
        assert json.loads(restarted.stdout.splitlines()[-1]) == view["stop_timer"]

        guest = client.post("/barathons/join-guest", json={
            "join_code": view["join_code"], "username": "Invité Chrono",
        })
        assert guest.status_code == 201, guest.text
        guest_headers = {"Authorization": f"Bearer {guest.json()['access_token']}"}
        assert client.get(path, headers=guest_headers).json()["stop_timer"] == view["stop_timer"]
        assert timer_action(client, path_timer, guest_headers, "resume", 2).status_code == 403
        assert timer_action(client, path_timer, user_auth_headers, "set_duration", 2, duration_seconds=1800).status_code == 204
        assert timer_action(client, path_timer, user_auth_headers, "resume", 3).status_code == 204
        resumed = client.get(path, headers=guest_headers).json()["stop_timer"]
        assert resumed["started_at_ms"] == utc_ms(initial_time)
        assert resumed["paused_at_ms"] is None
        assert resumed["deadline_at_ms"] - resumed["server_now_ms"] == 25 * 60_000
        # A delayed retry of the original pause loses its compare-and-set.
        assert timer_action(client, path_timer, user_auth_headers, "pause", 1).status_code == 409
        clock.now += timedelta(minutes=26)
        expired = client.get(path, headers=guest_headers).json()["stop_timer"]
        assert expired["deadline_at_ms"] < expired["server_now_ms"]
        assert timer_action(client, path_timer, guest_headers, "start", 4).status_code == 204
        assert client.get(path, headers=guest_headers).json()["stop_timer"] == expired

        # Reaching 0 keeps barathon started and permits advancing to the next stop
        next_step = client.post(f"{path}/next-step?expected_stop_id={stop_id}", headers=user_auth_headers)
        assert next_step.status_code == 200, next_step.text
        after_next = client.get(path, headers=guest_headers).json()
        assert after_next["status"] == "started"
        assert after_next["stop_timer"]["stop_id"] == barathon.stops[2].id
        assert after_next["stop_timer"]["started_at_ms"] is None
        assert after_next["stop_timer"]["deadline_at_ms"] is None
    finally:
        engine.dispose()


def test_timer_ws_committed_start_retry_and_guard_against_old_stop(
    client, db_session, test_user, test_user_2, user_auth_headers, user_2_auth_headers, clock
):
    barathon = create_sample_barathon(db_session, test_user, test_user_2)
    first, second = barathon.stops[1:]
    path = f"/barathons/{barathon.id}"
    first_timer = f"{path}/stops/{first.id}/timer"
    token = user_2_auth_headers["Authorization"].split()[1]
    with client.websocket_connect(f"/ws{path}?token={token}") as ws:
        ws.send_json({"type": "PING"})
        assert ws.receive_json()["type"] == "PONG"
        assert timer_action(client, first_timer, user_auth_headers, "start", 0).status_code == 204
        assert ws.receive_json() == {"type": "BARATHON_STOP_TIMER_UPDATED", "barathon_id": barathon.id}
        before = client.get(path, headers=user_2_auth_headers).json()["stop_timer"]
        assert before["started_at_ms"] == utc_ms(clock.now)
        assert timer_action(client, first_timer, user_2_auth_headers, "start", 0).status_code == 409

        step = f"{path}/next-step?expected_stop_id={first.id}"
        assert client.post(step, headers=user_auth_headers).status_code == 200
        assert ws.receive_json()["type"] == "BARATHON_NEXT_STEP"
        assert client.post(step, headers=user_auth_headers).status_code == 409
        assert timer_action(client, first_timer, user_auth_headers, "pause", 1).status_code == 409
        fresh = client.get(path, headers=user_2_auth_headers).json()["stop_timer"]
        assert fresh["stop_id"] == second.id
        assert fresh["started_at_ms"] is None
        assert fresh["deadline_at_ms"] is None


def test_replacement_retains_timer_and_inserted_stage_gets_its_own_timer(
    client, db_session, test_user, user_auth_headers, clock
):
    barathon = create_sample_barathon(db_session, test_user)
    stop_id = barathon.stops[1].id
    path = f"/barathons/{barathon.id}"
    stop_path = f"{path}/stops/{stop_id}"
    assert timer_action(client, f"{stop_path}/timer", user_auth_headers, "start", 0).status_code == 204
    original = client.get(path, headers=user_auth_headers).json()["stop_timer"]
    location = {"name": "Un autre bar", "latitude": 43.603, "longitude": 1.444}
    replaced = client.post(f"{stop_path}/replace", headers=user_auth_headers, json={
        **location, "reason": "Fermé",
    }).json()["stop_timer"]
    assert replaced["started_at_ms"] == original["started_at_ms"]
    assert replaced["deadline_at_ms"] == original["deadline_at_ms"]

    added = client.post(f"{path}/stops/add", headers=user_auth_headers, json={
        **location, "position": "before_current", "current_stop_id": stop_id,
    })
    assert added.status_code == 201, added.text
    inserted = added.json()["stop_timer"]
    assert inserted["stop_id"] != stop_id
    assert inserted["started_at_ms"] is None

    assert client.post(f"{path}/stops/{inserted['stop_id']}/complete", headers=user_auth_headers).status_code == 200
    restored = client.get(path, headers=user_auth_headers).json()["stop_timer"]
    assert restored["stop_id"] == stop_id
    assert restored["deadline_at_ms"] == original["deadline_at_ms"]
    assert restored["version"] > replaced["version"]

    assert client.post(f"{path}/stop", headers=user_auth_headers).status_code == 200
    assert client.get(path, headers=user_auth_headers).json()["stop_timer"] is None


def test_concurrent_starts_commit_once_on_independent_connections(
    client, test_user, user_auth_headers, tmp_path, clock
):
    engine = create_engine(f"sqlite:///{tmp_path / 'race.db'}")
    Base.metadata.create_all(engine)
    competing_updates = Barrier(2, timeout=5)

    def override_get_db():
        with Session(engine) as db:
            yield db

    app.dependency_overrides[get_db] = override_get_db
    try:
        with Session(engine) as db:
            owner = models.User(
                id=test_user.id,
                email=test_user.email,
                username=test_user.username,
                password_hash=test_user.password_hash,
            )
            db.add(owner)
            db.flush()
            barathon = create_sample_barathon(db, owner)
            path = f"/barathons/{barathon.id}"
            timer_path = f"{path}/stops/{barathon.stops[1].id}/timer"

        @event.listens_for(engine, "before_cursor_execute")
        def overlap_updates(conn, cursor, statement, params, context, executemany):
            if statement.startswith("UPDATE barathon_stops"):
                competing_updates.wait()

        def attempt_start():
            worker = TestClient(app)
            try:
                return timer_action(worker, timer_path, user_auth_headers, "start", 0).status_code
            finally:
                worker.close()

        with ThreadPoolExecutor(max_workers=2) as workers:
            results = list(workers.map(lambda _: attempt_start(), range(2)))
        assert sorted(results) == [204, 409]
        timer = client.get(path, headers=user_auth_headers).json()["stop_timer"]
        assert timer["version"] == 1
        assert timer["started_at_ms"] == utc_ms(clock.now)
    finally:
        engine.dispose()


def test_additive_migration_keeps_legacy_stop(tmp_path, monkeypatch):
    from pathlib import Path

    from alembic import command
    from alembic.config import Config
    from alembic.script import ScriptDirectory

    backend = Path(__file__).resolve().parents[1]
    url = f"sqlite:///{tmp_path / 'legacy_timer.db'}"
    cfg = Config(str(backend / "alembic.ini"))
    cfg.set_main_option("script_location", str(backend / "alembic"))
    cfg.attributes["configure_logger"] = False
    monkeypatch.setenv("DATABASE_URL", url)

    engine = create_engine(url)
    try:
        # Legacy stop row, with the old time columns at the pilot's Alembic head.
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "CREATE TABLE barathon_stops (id INTEGER PRIMARY KEY, entered_at DATETIME, "
                "left_at DATETIME, is_completed BOOLEAN NOT NULL)"
            )
            conn.exec_driver_sql("INSERT INTO barathon_stops (id, is_completed) VALUES (10, 0)")
        command.stamp(cfg, "b1c2d3e4f5a6")
        assert ScriptDirectory.from_config(cfg).get_revision("d5a4a8f4e671").down_revision == "b1c2d3e4f5a6"
        command.upgrade(cfg, "d5a4a8f4e671")
        with engine.connect() as conn:
            row = conn.exec_driver_sql(
                "SELECT id, entered_at, left_at, is_completed, timer_version, "
                "timer_deadline_at, timer_paused_at, timer_duration_seconds FROM barathon_stops"
            ).one()
        assert tuple(row) == (10, None, None, 0, 0, None, None, None)
    finally:
        engine.dispose()
