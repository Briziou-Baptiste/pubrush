#!/usr/bin/env bash
# Harnais reproductible de qualification PostgreSQL 15 pour SEC-WEB-AUTH-001.
# Atteste : le moteur PostgreSQL 15 réel, la suite ciblée test_web_auth.py sans SQLite,
# la révision Alembic d7b31825ec42, les cascades FK ON DELETE CASCADE, le binaire de repli
# (4d1adaf), la compatibilité Photo Mystère PG15 sur base migrée, et l'initContainer --keep-migration.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BACKEND_DIR="$REPO_ROOT/backend"
PYTHON_BIN="${PYTHON_BIN:-}"
if [ -z "$PYTHON_BIN" ]; then
  if [ -x "$BACKEND_DIR/.venv/bin/python" ]; then
    PYTHON_BIN="$BACKEND_DIR/.venv/bin/python"
  else
    PYTHON_BIN="$(command -v python3)"
  fi
fi

FALLBACK_REF="${FALLBACK_REF:-4d1adaf}"
PG_IMAGE="${PG_IMAGE:-postgres:15-alpine}"
PG_PORT="${PG_PORT:-15439}"
CID="pubrush-sec-pg15-$$"
OLD_WT="$(mktemp -d "${TMPDIR:-/tmp}/pubrush-old-XXXXXX")"
rmdir "$OLD_WT"

cleanup() {
  docker rm -f "$CID" >/dev/null 2>&1 || true
  if [ -d "$OLD_WT" ]; then
    git -C "$REPO_ROOT" worktree remove --force "$OLD_WT" >/dev/null 2>&1 || rm -rf "$OLD_WT"
  fi
}
trap cleanup EXIT

echo "=== 0. DÉMARRAGE CONTENEUR JETABLE POSTGRESQL 15 ($PG_IMAGE) ==="
docker run -d --rm --name "$CID" \
  -e POSTGRES_USER=pubrush_ci \
  -e POSTGRES_PASSWORD=pubrush_ci_pass \
  -e POSTGRES_DB=pubrush_web_auth \
  -p "127.0.0.1:${PG_PORT}:5432" \
  "$PG_IMAGE" >/dev/null

for _ in $(seq 1 40); do
  if docker exec "$CID" psql -h 127.0.0.1 -U pubrush_ci -d pubrush_web_auth -tAc "SELECT 1" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

echo "=== 1. ATTESTATION MOTEUR POSTGRESQL 15 ==="
docker exec "$CID" psql -U pubrush_ci -d pubrush_web_auth -tAc \
  "SELECT version() || ' | num=' || current_setting('server_version_num') || ' | db=' || current_database() || ' | user=' || current_user;"
docker exec "$CID" psql -U pubrush_ci -d pubrush_web_auth -c "CREATE DATABASE pubrush_rollback;" >/dev/null
docker exec "$CID" psql -U pubrush_ci -d pubrush_web_auth -c "CREATE DATABASE pubrush_photo_pg15;" >/dev/null

PG_URL_AUTH="postgresql+psycopg://pubrush_ci:pubrush_ci_pass@127.0.0.1:${PG_PORT}/pubrush_web_auth"
PG_URL_ROLLBACK="postgresql+psycopg://pubrush_ci:pubrush_ci_pass@127.0.0.1:${PG_PORT}/pubrush_rollback"
PG_URL_PHOTO="postgresql+psycopg://pubrush_ci:pubrush_ci_pass@127.0.0.1:${PG_PORT}/pubrush_photo_pg15"

echo "=== 2. EXÉCUTION CIBLEE test_web_auth.py SUR POSTGRESQL 15 (SANS SQLITE) ==="
(
  cd "$BACKEND_DIR"
  PYTHONPATH=. PYTHON_DOTENV_DISABLED=1 \
  WEB_AUTH_PG_TEST_URL="$PG_URL_AUTH" \
  WEB_AUTH_REQUIRE_PG15=1 \
  "$PYTHON_BIN" -m pytest -v -ra tests/test_web_auth.py
)

echo "=== 3. VALIDATION PHOTO MYSTÈRE POSTGRESQL 15 SUR BASE JETABLE MIGRÉE HEAD ==="
(
  cd "$BACKEND_DIR"
  PYTHONPATH=. PYTHON_DOTENV_DISABLED=1 DATABASE_URL="$PG_URL_PHOTO" "$PYTHON_BIN" -m alembic upgrade head
  PYTHONPATH=. PYTHON_DOTENV_DISABLED=1 PG_TEST_DATABASE_URL="$PG_URL_PHOTO" \
    "$PYTHON_BIN" -m pytest -v -ra tests/test_photo_adversarial_pg.py
)

echo "=== 4. MIGRATION f2d18a7c9b31 -> d7b31825ec42 + ROLLBACK $FALLBACK_REF + --keep-migration ==="
(
  cd "$BACKEND_DIR"
  PYTHONPATH=. PYTHON_DOTENV_DISABLED=1 DATABASE_URL="$PG_URL_ROLLBACK" "$PYTHON_BIN" -m alembic upgrade f2d18a7c9b31
  PYTHONPATH=. PYTHON_DOTENV_DISABLED=1 DATABASE_URL="$PG_URL_ROLLBACK" "$PYTHON_BIN" -c '
import os
from datetime import timedelta
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from app.models import Barathon, BarathonParticipant, BarathonStop, User, utc_now
from app.security import hash_password

engine = create_engine(os.environ["DATABASE_URL"], future=True)
now = utc_now()
with Session(engine) as db:
    owner = User(email="owner@example.com", username="OwnerPG15", password_hash=hash_password("pass1234"), is_guest=False, is_admin=False)
    extra = User(email="extra@example.com", username="ExtraPG15", password_hash=hash_password("pass1234"), is_guest=False, is_admin=False)
    guest = User(email="guest_abc@pubrush.local", username="GuestPG15", password_hash=hash_password("rand"), is_guest=True, is_admin=False)
    db.add_all([owner, extra, guest])
    db.flush()
    barathon = Barathon(
        name="Legacy PG15 Barathon",
        created_by_user_id=owner.id,
        status="started",
        has_started=True,
        invitation_mode="open_code",
        join_code="RUSH-LEG1",
        start_datetime=now - timedelta(minutes=10),
        end_datetime=now + timedelta(hours=2),
        travel_time_between_bars_minutes=5,
        max_time_in_bar_minutes=20,
    )
    db.add(barathon)
    db.flush()
    stop = BarathonStop(
        barathon_id=barathon.id, name="Le Pub", latitude=43.6, longitude=1.44, stop_order=1,
        timer_duration_seconds=1200, timer_deadline_at=now + timedelta(minutes=18), timer_version=2,
    )
    db.add(stop)
    db.add(BarathonParticipant(barathon_id=barathon.id, user_id=owner.id, role="creator"))
    db.add(BarathonParticipant(barathon_id=barathon.id, user_id=guest.id, role="participant"))
    db.commit()
    print(f"Seeded f2d18a7c9b31: barathon_id={barathon.id}, owner={owner.id}, guest={guest.id}, extra={extra.id}")
engine.dispose()
'
  PYTHONPATH=. PYTHON_DOTENV_DISABLED=1 DATABASE_URL="$PG_URL_ROLLBACK" "$PYTHON_BIN" -m alembic upgrade head
  PYTHONPATH=. PYTHON_DOTENV_DISABLED=1 DATABASE_URL="$PG_URL_ROLLBACK" "$PYTHON_BIN" -c '
import os, secrets
from datetime import timedelta
from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import Session
from app.models import BarathonParticipant, User, WebSession, WsTicket, utc_now
from app.services import web_auth

engine = create_engine(os.environ["DATABASE_URL"], future=True)
with Session(engine) as db:
    rev = db.execute(text("SELECT version_num FROM alembic_version")).scalar_one()
    assert rev == "d7b31825ec42", rev
    extra = db.scalar(select(User).where(User.email == "extra@example.com"))
    guest = db.scalar(select(User).where(User.email == "guest_abc@pubrush.local"))
    gp = db.scalar(select(BarathonParticipant).where(BarathonParticipant.user_id == guest.id))
    d1, d2 = web_auth.digest(secrets.token_urlsafe(32)), web_auth.digest(secrets.token_urlsafe(32))
    db.add(WebSession(digest=d1, user_id=extra.id, expires_at=utc_now() + timedelta(hours=1)))
    db.add(WebSession(digest=d2, user_id=guest.id, participant_id=gp.id, expires_at=utc_now() + timedelta(hours=1)))
    db.flush()
    db.add(WsTicket(digest=web_auth.digest(secrets.token_urlsafe(32)), target="me", session_digest=d1, expires_at=utc_now() + timedelta(seconds=30)))
    db.add(WsTicket(digest=web_auth.digest(secrets.token_urlsafe(32)), target="barathon:1", session_digest=d2, expires_at=utc_now() + timedelta(seconds=30)))
    db.commit()
    print(f"Verified alembic_version={rev} and seeded web_sessions (2) + ws_tickets (2)")
engine.dispose()
'
)

git -C "$REPO_ROOT" worktree add --detach "$OLD_WT" "$FALLBACK_REF" >/dev/null
(
  cd "$OLD_WT/backend"
  PYTHONPATH=. PYTHON_DOTENV_DISABLED=1 TESTING=true DATABASE_URL="$PG_URL_ROLLBACK" "$PYTHON_BIN" -c '
from fastapi.testclient import TestClient
from sqlalchemy import text
from app.main import app
from app.db import engine

client = TestClient(app)
r1 = client.post("/login", json={"email": "owner@example.com", "password": "pass1234"})
assert r1.status_code == 200, r1.text
owner_tok = r1.json()["access_token"]
r2 = client.post("/login", json={"email": "extra@example.com", "password": "pass1234"})
assert r2.status_code == 200, r2.text
extra_tok = r2.json()["access_token"]
oh = {"Authorization": f"Bearer {owner_tok}"}
eh = {"Authorization": f"Bearer {extra_tok}"}

assert client.get("/me", headers=oh).status_code == 200
prev = client.get("/barathons/by-code/RUSH-LEG1")
assert prev.status_code == 200, prev.text
bid = prev.json()["id"]
detail = client.get(f"/barathons/{bid}", headers=oh).json()
assert detail["stop_timer"]["duration_seconds"] == 1200, detail.get("stop_timer")
assert detail["stop_timer"]["version"] == 2, detail.get("stop_timer")
guest_id = next(p["user"]["id"] for p in detail["participants"] if p["user"]["is_guest"])

assert client.delete(f"/barathons/{bid}/participants/{guest_id}", headers=oh).status_code == 200
assert client.delete("/me", headers=eh).status_code == 200

with engine.connect() as conn:
    assert conn.execute(text("SELECT count(*) FROM web_sessions")).scalar_one() == 0
    assert conn.execute(text("SELECT count(*) FROM ws_tickets")).scalar_one() == 0
    assert conn.execute(text("SELECT version_num FROM alembic_version")).scalar_one() == "d7b31825ec42"
    ver = int(conn.execute(text("SELECT current_setting(\x27server_version_num\x27)::int")).scalar_one())
    assert 150000 <= ver < 160000
print("PASS fallback binary 4d1adaf on PG15 d7b31825ec42 (auth, legacy code, stop_timer, participant kick & account delete ON DELETE CASCADE)")
'
  echo "--- Check old migration image rejects unknown revision d7b31825ec42 without --keep-migration ---"
  if PYTHONPATH=. PYTHON_DOTENV_DISABLED=1 DATABASE_URL="$PG_URL_ROLLBACK" "$PYTHON_BIN" -m alembic current 2>&1; then
    echo "Expected old alembic tree to fail on d7b31825ec42" >&2
    exit 1
  fi
)

echo "=== 5. VÉRIFICATION IMAGE DE MIGRATION COMPATIBLE (--keep-migration NO-OP) ==="
(
  cd "$BACKEND_DIR"
  PYTHONPATH=. PYTHON_DOTENV_DISABLED=1 DATABASE_URL="$PG_URL_ROLLBACK" "$PYTHON_BIN" -m alembic upgrade head
  PYTHONPATH=. PYTHON_DOTENV_DISABLED=1 DATABASE_URL="$PG_URL_ROLLBACK" "$PYTHON_BIN" -m alembic current
)
(
  cd "$REPO_ROOT"
  "$PYTHON_BIN" -m unittest discover -s pubrush-k8s/monopod/tests -v
)

echo "ALL POSTGRESQL 15 QUALIFICATIONS PASSED!"
