# PubRush — État Réel du Projet

**Vérifié le :** 13 décembre 2026 *(socle `main` `4d2c62c` + consolidations doc PR #7 & `CONTEXT-OPTIMIZATION-001`)*.

## 1. Git & Travaux en Cours
- **`origin/main`** : socle applicatif `4d2c62c` (`fix: preserve timers and repair guest invitations`), complété par `PRODUCT-ROADMAP-001` (PR #7) et `CONTEXT-OPTIMIZATION-001`.
- **PR #6 (`feature/web-pilot-001`, Draft, `6fbc1cc`)** : `WEB-PILOT-001` — pilote invité web (`/join`, `/join/[code]`, MapLibre OpenFreeMap) + fix CI Python `3.11`. Recette physique partielle (**6/10 scénarios validés**) ; `G0` + scénarios restants requis avant merge.
- **PR #8 (`feat/web-timer-sync-001`, Draft, `fbb9923`, base `feature/web-pilot-001`)** : `CHRONO-SYNC-001` / `WEB-TIMER-SYNC-001` — chronomètre partagé Mobile/Web (`PARTIAL` : tests PostgreSQL réel et recette physique en attente, dépendante de PR #6).
- **Travail local (`fix/chrono-stable`)** : dépôt principal sur `4d2c62c` avec `mobile/tests/timer-reconnect.test.cjs` modifié et fichiers locaux non suivis préservés.

## 2. Vérifications Socle `4d2c62c` & Suites
- **Backend (`backend/`)** : Python 3.11 (Dockerfile), FastAPI `0.128.8`, SQLAlchemy `2.0.48`, Alembic `1.16.5`, Psycopg `3.2.13`.
  - `pytest` (SQLite mémoire) : **`196 passed, 1 skipped`** *(test PostgreSQL réel ignoré)*.
  - Photo Mystère (`PHOTO-001`, PR #2) : fusionnée mais **OFF en prod** (`PHOTO_MYSTERY_ENABLED=false`).
  - GPS : aucune persistance SQL, diffusion RAM éphémère (TTL 60 s).
- **Mobile (`mobile/`)** : **Expo SDK 58** (`^58.0.0`), RN `0.88.0`, React `19.3.0`, Expo Router `~58.0.26`, `@pubrush-tester/mobile`.
  - `npx tsc --noEmit` : **0 erreur** *(requiert `expo-env.d.ts` en worktree neuf)*.
  - Tests Node 24 : `mobile/tests/ux-nav-001.test.cjs` échoue (`@expo/vector-icons` / régression pile `RegisterScreen.tsx:38`).
- **Web (`web/`)** : Next.js `16.4.2` (`output: "standalone"`), React `19.2.4` — `npx tsc --noEmit` : **0 erreur** ; `web/tests/join-page.test.cjs` PASS.
- **CI/CD (`.github/workflows/deploy.yml`)** : sur `main`, `run-backend-tests` référence encore `python-version: '3.9'` *(échoue sur runner Ubuntu 26.04, ce qui bloque aussi `deploy-mobile-test` EAS Preview ; `'3.11'` dans PR #6 `009a767`)*. Zéro déploiement K8s ou web automatique sur `main`.

## 3. Preuves `WEB-QUALIFICATION-001` (4 déc. 2026) & Rollback
- **Cluster K3s (`kubectl`)** : `pubrush-backend` **1/1 Ready** (Monopod actif, `Recreate`, HPA `1/1`, `uvicorn` unique). **Dérive Git vs prod :** `pubrush-k8s/backend-deployment.yaml` et `hpa.yaml` déclarent encore 2–5 réplicas (ne jamais appliquer bruts). `pubrush-web` **2/2 Ready**, `pubrush-db` **1/1 Ready** (`postgres:15-alpine`), aucun namespace staging distant.
- **Traefik v3 HTTPS/WSS** : `api.pubrush.com/health` `200`, `pubrush.com/delete-account` `200`, `wss://api.pubrush.com` rejet pré-acceptation `HTTP 403`.
- **EAS Preview** : Build #89 (`4d2c62c`, SDK `58.0.0`, runtime `1.0.0`) actif sur groupes iOS (`e8e67ef8-...`) et Android (`497d829e-...`).
- **Rollback** : K8s `./pubrush-k8s/monopod/rollback-backend.sh` *(zéro multipod sans Redis Pub/Sub)* ; EAS `cd mobile && eas update:republish --group <id> --destination-branch preview --non-interactive`.

## 4. Non Vérifié & Prérequis Pré-ouverture Publique
- État en direct du cluster K3s, des groupes EAS `preview` et de `pubrush.com` / `api.pubrush.com` postérieur au 4 déc. 2026.
- Finalisation recette physique PR #6 (4/10 scénarios restants + `G0`) et recette PostgreSQL réel + physique PR #8 (`CHRONO-SYNC-001`).
- `SEC-WEB-AUTH-001` (cookie `HttpOnly` + ticket WSS court + `next@16.4.2`) et `INVITE-CONTROL-001` requis avant ouverture publique (roadmap : `docs/product-roadmap-001/REPORT.md`).
