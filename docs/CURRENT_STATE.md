# PubRush — État Réel du Projet

**Vérifié le :** 13 décembre 2026 *(consolidation `main` après fusion coordonnée PR #13, PR #6 et PR #8 — qualification C3 complète)*.

## 1. Git & Intégrations Consolidées sur `main`
- **`origin/main`** : consolidé sur `690e5d9` (puis synchronisation documentaire courante), incluant :
  - **PR #10 (`70b1712`)** : CI/CD Python `3.11` + gating Expo Preview + tests scripts monopod.
  - **PR #11 (`b389e40`)** : mise à niveau sécurité Next.js `16.4.6`.
  - **PR #13 (`bd07d20`, HEAD `770b1bd`)** : bascule explicite et réversible `PAUSE_AUTO_EAS_PREVIEW` dans `.github/scripts/check_mobile_deploy.py` et `.github/workflows/deploy.yml` — **variable GitHub Actions `PAUSE_AUTO_EAS_PREVIEW=true` active**.
  - **PR #6 (`d578643`, qualifiée `82f59d8`)** : `WEB-PILOT-001` — pilote invité web (`/join`, `/join/[code]`, MapLibre OpenFreeMap Dark, GPS monotone C4) + architecture WSS sérialisée et bornée (`WSManager` : 1 écrivain/socket, file max `64`, plafond `1 024` connexions, délai `2 s`, révocation effective sur transport bloqué).
  - **PR #8 (`690e5d9`, qualifiée `273f0e3`)** : `CHRONO-SYNC-001` / `WEB-TIMER-SYNC-001` — chronomètre partagé serveur persistant (migration Alembic additive `d5a4a8f4e671`), modal mobile `ActiveParticipantsModal`, rollback monopod non destructif (`--keep-migration`) et harnais E2E Docker isolé (`docs/web-pilot-001/run-e2e.sh`).
- **Travail local (`fix/chrono-stable`)** : dépôt principal local conservé intact (`4d2c62c` + modifications locales non suivies/non commitées préservées).

## 2. Validations Acquises (Code `main`)
- **CI GitHub Actions post-fusion (`main`)** :
  - Post-PR #6 (`d578643`, run `49167018042`) et post-PR #8 (`690e5d9`, run `49167383004`) : **4/4 jobs de validation `success`** (`Backend Tests & Deployment Invariants`, `Mobile TypeScript Check`, `Web TypeScript Check`, `Detect Mobile Delivery Eligibility`) et `Expo Preview Test Publication` **`skipped`** (`should_deploy_mobile=false`, `decision=auto_eas_preview_paused`).
- **Backend (`backend/`)** : Python 3.11, FastAPI `0.128.8`, SQLAlchemy `2.0.48`, Alembic `1.16.5` (head `d5a4a8f4e671`), Psycopg `3.2.13`.
  - WSS validé sur `uvicorn.Server` réel + backpressure TCP (`SO_RCVBUF=4096`) : écrivain unique, ordre/coalescence `UPDATE`/`EXPIRED`/`BARATHON_STOPPED`, saturation `1013`, plafond `1 024` (1 025e rejetée), révocation `< 0.5 s` sans `PONG`/commande post-invalidation, réconciliation REST et zéro fuite.
  - Suites PostgreSQL réelles (`test_postgres_real_integration.py`, `test_photo_alembic.py`, `test_photo_adversarial_pg.py`) : **21/21 PASS** sur PR #6 (`b1c2d3e4f5a6`) et PR #8 (`d5a4a8f4e671`) ; gardes E2E (`test_e2e_qualification_guards.py`) : **79/79 PASS**.
  - GPS : aucune persistance SQL, diffusion RAM éphémère (TTL 60 s). Photo Mystère (`PHOTO-001`) : **OFF en prod** (`PHOTO_MYSTERY_ENABLED=false`).
- **Mobile (`mobile/`)** : Expo SDK 58 (`^58.0.0`), RN `0.88.0`, React `19.3.0`, Expo Router `~58.0.26`, `@pubrush-tester/mobile`. `npx tsc --noEmit` : **0 erreur** ; `node --test tests/*.test.cjs` : **158/158 PASS** (dont `ux-nav-001` et `active-revocation-and-timer`).
- **Web (`web/`)** : Next.js `16.4.6` (`output: "standalone"`), React `19.2.4` — `npx tsc --noEmit` : **0 erreur** ; `node --test tests/*.test.cjs` : **30/30 PASS** (dont proxy réseau loopback `recette-proxy.test.cjs`).
- **E2E Docker isolé (`bash docs/web-pilot-001/run-e2e.sh`)** : **PASS** (`exit 0`, `--network none`, `--read-only`, PostgreSQL 15 Unix socket + Chromium headless, prévol d'identité API/SQL positif, Scénarios 1/2/3, rédaction secrets proxy, 0 colonne GPS, 0 image résiduelle).
- **Recettes physiques propriétaire (historiques acquises)** : PR #6 (`WEB-PILOT-001`) et PR #8 (`WEB-TIMER-SYNC-001`) — **PASS**.

## 3. Production Actuelle (Pré-Livraison Backend-First) & Rollback
- **Production non encore déployée sur le nouveau `main`** : la prod reste sur le socle `4d2c62c` (Alembic `b1c2d3e4f5a6`, dernier relevé cluster K3s vérifié le 4 déc. 2026) — état réel du cluster à re-capturer avant déploiement.
- **Cluster K3s (`kubectl`, relevé 4 déc. 2026)** : `pubrush-backend` **1/1 Ready** (Monopod actif, `Recreate`, HPA `1/1`, digest `baptistebriziou/pubrush-backend@sha256:7ac8623cab93d289a7fa0a2675878979a8d52d0a74023e92bf31fc34bc7d12fc`), `pubrush-web` **2/2 Ready**, `pubrush-db` **1/1 Ready** (`postgres:15-alpine`).
- **EAS Preview actif** : Build #89 (`4d2c62c`, SDK `58.0.0`, runtime `1.0.0`) sur groupes iOS (`e8e67ef8-f81e-4b1e-b9e4-229acb86ed37`) et Android (`497d829e-4eda-4a55-88d8-b407677dac19`).
- **Rollback documenté** : voir [docs/web-pilot-001/QUALIFICATION_FINAL.md](web-pilot-001/QUALIFICATION_FINAL.md) — K3s `./pubrush-k8s/monopod/rollback-backend.sh --image <digest> --keep-migration` (sans `alembic downgrade`) ; EAS `eas update:republish --group <id> --destination-branch preview --non-interactive`.

## 4. Livraison Restante & Prérequis Pré-ouverture Publique
1. **Livraison Backend-First (en attente de go production)** : capturer l'état K3s en direct -> construire/pousser l'image backend depuis `main` (digest `@sha256:...`) -> déployer via `pubrush-k8s/monopod` + appliquer `alembic upgrade head` (`d5a4a8f4e671`) -> vérifier `/health`, `GET /barathons/{id}` (`stop_timer`) et `/delete-account` -> **maintenir le pilote web non exposé publiquement**.
2. **Livraison Mobile Preview (après validation `api.pubrush.com` sur `d5a4a8f4e671`)** : passer `PAUSE_AUTO_EAS_PREVIEW=false` et lancer manuellement `workflow_dispatch` sur `main` avec `publish_mobile_preview=true`.
3. **Prérequis avant ouverture publique du web** : `SEC-WEB-AUTH-001` (cookie `HttpOnly` + ticket WSS court) et `INVITE-CONTROL-001` (roadmap : [docs/product-roadmap-001/REPORT.md](product-roadmap-001/REPORT.md)).
