# PubRush — État Réel du Projet

**Vérifié le :** 11 décembre 2026 *(base `origin/main` = `4d2c62cf995d1f8a01951b15782c442cb9cc7484`)*.

## 1. Git & Travaux en Cours
- **`origin/main` (`4d2c62c`)** : référence distante stable (`fix: preserve timers and repair guest invitations`).
- **`main` local (`ed7f14b`)** : en retard de 3 commits dans le dépôt principal ; branche locale active **`fix/chrono-stable`** sur `4d2c62c` avec `mobile/tests/timer-reconnect.test.cjs` modifié et fichiers locaux non suivis (`docs/`, `scripts/`, mocks web mobile) à préserver.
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
- **CI/CD (`.github/workflows/deploy.yml`)** : valide backend (`pytest` + `pubrush-k8s/monopod/tests` : **26/26 OK**), `tsc` mobile et `tsc` web sur PR/push `main` ; push `main` publie **EAS Update `preview`** uniquement (**zéro déploiement K8s auto**). Sur `origin/main`, le workflow référence encore `python-version: '3.9'` (`'3.11'` dans PR #6 `009a767`).

## 3. Preuves `WEB-QUALIFICATION-001` (relevé du 4 déc. 2026) & Rollback
- **Cluster K3s (`kubectl`, 4 déc. 2026)** :
  - `pubrush-backend` **1/1 Ready** (Monopod actif, `Recreate`, HPA `1/1`, 1 processus `uvicorn`, `10.42.0.216:8000`). **Dérive Git vs prod :** `pubrush-k8s/backend-deployment.yaml` et `hpa.yaml` déclarent encore 2–5 réplicas — ne jamais les appliquer bruts.
  - `pubrush-web` **2/2 Ready** (sans `pubrush-web-hpa`), `pubrush-db` **1/1 Ready** (`postgres:15-alpine`), `PHOTO_MYSTERY_ENABLED="false"`, aucun namespace staging distant.
  - Traefik v3 HTTPS/WSS vérifié (`api.pubrush.com/health` `200`, `pubrush.com/delete-account` `200`, `wss://api.pubrush.com` rejet pré-acceptation `HTTP 403` atteint sur FastAPI).
- **EAS Preview (4 déc. 2026)** : Build #89 (`4d2c62c`, SDK `58.0.0`, runtime `1.0.0`) actif avec deux groupes distincts iOS (`e8e67ef8-...`) et Android (`497d829e-...`).
- **Diagnostic `ux-nav-001` (4 déc. 2026)** : échec combiné d'un mock manquant (`@expo/vector-icons` / `router` dans `ux-nav-001.test.cjs`) et d'une régression mineure dans `RegisterScreen.tsx:38` (`router.replace('/home')` laisse `login` dans la pile).
- **Rollback** : K8s `./pubrush-k8s/monopod/rollback-backend.sh` *(ne jamais repasser multipod sans Redis Pub/Sub)* ; EAS `cd mobile && eas update:republish --group <id> --destination-branch preview --non-interactive`.

## 4. Non Vérifié (11 déc. 2026) & Prérequis Ouverts
- État en direct aujourd'hui (postérieur au 4 déc. 2026) du cluster K3s, des groupes EAS `preview` et des endpoints `pubrush.com` / `api.pubrush.com` (aucune requête prod exécutée le 11 déc.).
- Recette physique iPhone Safari / Android Chrome / Expo Go SDK 58 à froid (Gate 0 et PR #6) non exécutée.
- `WEB-SECURITY-001` (cookie `HttpOnly` + ticket WSS éphémère) et mise à jour Next.js `16.4.2` requis avant ouverture publique du pilote web.
