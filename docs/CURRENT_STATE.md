# PubRush — État Réel du Projet

**Vérifié le :** 11 décembre 2026 *(base `origin/main` = `4d2c62cf995d1f8a01951b15782c442cb9cc7484`)*.

## 1. Git & Travaux en Cours
- **`origin/main` (`4d2c62c`)** : référence distante stable (`fix: preserve timers and repair guest invitations`).
- **`main` local (`ed7f14b`)** : en retard de 3 commits dans le dépôt principal ; branche locale active **`fix/chrono-stable`** sur `4d2c62c` avec modifications locales non commitées (`mobile/tests/timer-reconnect.test.cjs`, `scripts/`, mocks web mobile, rapports locaux) à préserver.
- **PR #6 (`feature/web-pilot-001` à `966900d`, worktree dédié)** : pilote invité web (`WEB-PILOT-001-C1` sur `/join` & `/join/[code]`) + fix CI Python `3.11`. **Non fusionnée.**

## 2. Vérifications `origin/main@4d2c62c` (11 déc. 2026)
- **Backend (`backend/`)** : Python 3.11 (Dockerfile), FastAPI `0.128.8`, SQLAlchemy `2.0.48`, Alembic `1.16.5`, Psycopg `3.2.13`.
  - `pytest` (SQLite mémoire) : **`196 passed, 1 skipped`** *(le test ignoré couvre PostgreSQL réel)*.
  - Photo Mystère : fusionnée sur `main` (PR #2 `47e3ba4`), désactivée par défaut (`PHOTO_MYSTERY_ENABLED=false`).
  - GPS : aucune persistance SQL, diffusion RAM éphémère (TTL 60 s, watcher 15 s).
- **Mobile (`mobile/`)** : **Expo SDK 58** (`^58.0.0`), RN `0.88.0`, React `19.3.0`, Expo Router `~58.0.26`, `@pubrush-tester/mobile`.
  - `npx tsc --noEmit` : **0 erreur** *(requiert `expo-env.d.ts` en worktree neuf)*.
  - Tests Node : **10/11 fichiers PASS (`140` assertions)** ; `mobile/tests/ux-nav-001.test.cjs` échoue sous Node 24 ESM (`@expo/vector-icons/build/createIconSet`).
- **Web (`web/`)** : Next.js `16.4.2` (`output: "standalone"`), React `19.2.4`.
  - `npx tsc --noEmit` : **0 erreur** ; `web/tests/join-page.test.cjs` : **1/1 PASS** sur `origin/main` *(PR #6 rapporte 17/17 PASS et build 16/16 pages)*.
  - Routes : `/`, `/login`, `/profile`, `/delete-account`, `/join/[code]`, `/photo-capture`, `/admin`, `/cgu`, `/privacy`, `/legal`.
- **CI/CD (`.github/workflows/deploy.yml`)** :
  - Valide backend (`pytest` + `pubrush-k8s/monopod/tests` : **26/26 OK**), `tsc` mobile et `tsc` web sur PR/push `main`.
  - Push `main` publie **EAS Update `preview`** uniquement ; **zéro déploiement K8s automatique**.
  - Note : `origin/main` utilise encore `python-version: '3.9'` en CI (`'3.11'` dans PR #6 `009a767`).

## 3. Infrastructure K8s & Rollback
- **Dernier relevé cluster vérifié** (27–28 oct. 2026, `docs/photo-001/AUDIT.md` & `STABLE_TAG_MESSAGE.txt`) : backend **Monopod `1/1`** (`Recreate`, HPA `1/1`), PostgreSQL Deployment `pubrush-db` (`postgres:15-alpine`, PVC 5 Gi), Photo Mystère off, aucun `pubrush-web` vérifié actif.
- **Rollback** : K8s `./pubrush-k8s/monopod/rollback-backend.sh` *(ne jamais repasser multipod sans Redis Pub/Sub)* ; EAS `cd mobile && eas update:republish --group <id> --destination-branch preview --non-interactive`.

## 4. Non Vérifié & Prérequis Ouverts
- État temps réel aujourd'hui du cluster K3s, des groupes EAS `preview` et de `pubrush.com` / `api.pubrush.com` (aucune requête prod exécutée).
- Recette physique iPhone Safari / Android Chrome / Expo Go SDK 58 à froid (Gate 0 et PR #6) non exécutée.
- `WEB-SECURITY-001` (cookie `HttpOnly` + ticket WSS éphémère) et mise à jour Next.js `16.4.2` requis avant ouverture publique du pilote web.
