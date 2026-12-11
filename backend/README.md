# PubRush Backend (FastAPI)

FastAPI service (Python 3.11, SQLAlchemy 2.0, Alembic, Psycopg 3, WebSockets).

## Setup
```bash
cd backend
python3.11 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
alembic upgrade head
uvicorn app.main:app --reload
```

## Validation
```bash
cd backend && PYTHONPATH=. .venv/bin/pytest
```
Note: PostgreSQL real-integration tests skip cleanly when no PostgreSQL `DATABASE_URL` is provided (SQLite in-memory default in unit tests).
