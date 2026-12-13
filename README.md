# PubRush 🍻

PubRush is a collaborative barathon platform (mobile Expo app, FastAPI backend, Next.js web portal, and Kubernetes manifests).

## Architecture
- `mobile/` — React Native Expo SDK 58 app (`expo-router`, iOS / Android via `@pubrush-tester/mobile`).
- `backend/` — FastAPI (Python 3.11), PostgreSQL / SQLAlchemy 2.0, Alembic, WebSockets.
- `web/` — Next.js 16 (`output: "standalone"`), public pages, `/delete-account`, `/photo-capture`, `/join/[code]`, `/admin`.
- `pubrush-k8s/` — Kubernetes manifests, Traefik v3, Monopod `1/1` tooling (`monopod/`), and isolated staging (`staging/`).
- `docs/` — Documentation index (`docs/INDEX.md`), current verified state, ADRs, store policies, and historical reports.

## Quick Start
- **Backend** : `cd backend && python3.11 -m venv .venv && source .venv/bin/activate && pip install -r requirements.txt` — see [backend/README.md](backend/README.md).
- **Mobile** : `cd mobile && npm ci --legacy-peer-deps` — see [mobile/README.md](mobile/README.md).
- **Web** : `cd web && npm ci` — see [web/README.md](web/README.md).
- **Local DB** : `docker compose up -d`.

## Documentation & Agent Rules
- [Agent Instructions](AGENTS.md)
- [Documentation Index (Task Routing)](docs/INDEX.md)
- [Current Verified State](docs/CURRENT_STATE.md)
- [Project Overview](docs/PROJECT.md) · [Architecture Decisions](docs/DECISIONS.md) · [Backlog](docs/BACKLOG.md)
- Store compliance: [Release Checklist](docs/store/RELEASE_CHECKLIST.md), [Privacy Policy](docs/store/PRIVACY_POLICY.md), [Terms of Service](docs/store/TERMS_OF_SERVICE.md).

## CI/CD
`.github/workflows/deploy.yml` runs backend `pytest`, `pubrush-k8s/monopod/tests`, mobile `tsc`, and web `tsc` on PRs and pushes to `main`, and publishes EAS Update `preview` (`@pubrush-tester/mobile`) on push to `main` (no automatic K8s production deploy).
