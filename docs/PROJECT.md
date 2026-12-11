# PubRush — Présentation et Architecture du Projet

**PubRush** est un monorepo collaboratif (mobile, web, API, manifests Kubernetes) pour organiser et suivre des barathons en temps réel.

## 1. Architecture du Dépôt

```text
pubrush/
├── backend/          # API FastAPI (Python 3.11), SQLAlchemy 2.0, Alembic, WebSockets
│   ├── app/          # api, core (lifespan, logging_filter, rate_limiter), models, schemas, services, websocket
│   ├── alembic/      # Migrations PostgreSQL
│   └── tests/        # Suite pytest (SQLite mémoire + tests PostgreSQL optionnels)
├── mobile/           # App React Native 0.88 / Expo SDK 58 / Expo Router
│   ├── src/          # Écrans, composants, hooks, services (dont active_barathon & photoMystery)
│   └── tests/        # Tests unitaires Node (.test.cjs)
├── web/              # Portail Next.js 16.4.2 standalone (React 19, Tailwind v4, Leaflet)
│   ├── src/app/      # /, /login, /profile, /delete-account, /join/[code], /photo-capture, /admin
│   └── tests/        # Tests Node (join-page.test.cjs)
├── pubrush-k8s/      # Manifestes Kubernetes (Traefik v3, Postgres, Backend, Web, HPA, monopod/, staging/)
├── docs/             # Documentation active, store/ et archives historiques (voir docs/INDEX.md)
└── .github/workflows/# CI GitHub Actions + EAS Update preview sur main
```

## 2. Composants & Capacités

| Composant | Stack principale | Responsabilités clés |
|---|---|---|
| **Backend** | Python 3.11, FastAPI 0.128, SQLAlchemy 2.0, Psycopg 3, Argon2/JWT | Auth, barathons, recherche de bars (Overpass/Photon), routage piéton, dépenses, WebSockets GPS en RAM (`ConnectionManager`), `DELETE /me`, Photo Mystère (`/tmp` RAM chiffré, flag-gated). |
| **Mobile** | Expo SDK 58, Expo Router, Reanimated, `react-native-maps` | Création/optimisation de parcours, suivi GPS premier plan avec hystérésis, sync WebSocket, invitations QR/`join_code`, dépenses, Photo Mystère. Distribution test via EAS Update `preview` (`@pubrush-tester/mobile`). |
| **Web** | Next.js 16 (`output: "standalone"`), React 19, Tailwind v4 | Vitrine, mentions légales/CGU/confidentialité, suppression autonome (`/delete-account`), capture Photo Mystère (`/photo-capture`), administration (`/admin`), compagnon invité (`/join/[code]`). |
| **Infra** | K3s, Traefik v3 TLS, Docker multi-stage non-root | Hébergement VPS, scripts `pubrush-k8s/monopod/` (`1/1` `Recreate` tant que WebSockets en RAM), environnement isolé `pubrush-k8s/staging/`. |

## 3. Invariants et Gouvernance

Les règles non négociables (Git, non-persistance GPS, suppression de compte, Photo Mystère, sécurité Docker non-root, isolation prod/recette) et commandes de validation sont centralisées dans [`AGENTS.md`](../AGENTS.md). Pour l'état vérifié des branches, tests et déploiements, consulter [`CURRENT_STATE.md`](CURRENT_STATE.md).
