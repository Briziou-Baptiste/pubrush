# Qualification finale & Runbook Backend-First — WEB-PILOT-001 (PR #6) / WEB-TIMER-SYNC-001 (PR #8)

Date : 2026-12-13  
Référence `main` au moment de la qualification : `b389e405` (inclut PR #10 CI/CD gate Python 3.11 + Expo Preview et PR #11 Next.js `16.4.6`).

---

## 1. Distinction stricte des preuves

### 1.1 Validations physiques acquises du propriétaire *(conservées, aucune nouvelle recette manuelle)*
- **PR #6 (`feature/web-pilot-001`)** : G0, connexion invité web, partage GPS temps réel, cartographie, synchronisation des étapes, verrouillage, reconnexion, accueil, Photo Mystère et clôture — **PASS**.
- **PR #8 (`feat/web-timer-sync-001`)** : démarrage, pause, reprise, prolongation, arrivée tardive, verrouillage, reconnexion, fermeture/réouverture, changement d'étape et notifications — **PASS**.

### 1.2 Correction C3 du 13 décembre 2026

- **WSS #6 et #8**. Chaque connexion a un écrivain et une file de 64 messages au maximum. Le plafond de 1 024 connexions par processus inclut les fermetures. La file et l’envoi partagent le même délai de 2 s. Un client saturé est invalidé et doit se resynchroniser par REST après reconnexion (fermeture 1013 si le transport répond). Une révocation invalide aussitôt la lecture et les réponses, même en cas d’échec de la fermeture 1008. Les octets déjà transmis restent irrévocables.
- **Preuves locales**. Le scénario de 32 mises à jour concurrentes passe de 32 tâches résiduelles et 32 envois simultanés à un seul écrivain, sans tâche par message. Sur le protocole Uvicorn réel avec transport simulé saturé, le test observe une trame de données puis une fermeture, sans PONG à la reprise. Les tests couvrent aussi les deux canaux, la vérification GPS interrompue, la saturation de la file et le dernier événement de fin.
- **E2E #8**. Lancer `bash docs/web-pilot-001/run-e2e.sh` à partir du commit à qualifier. Le script construit les entrées suivies de `HEAD` avec Docker local. Le build nécessite les images et dépendances. L’exécution utilise uniquement le loopback du conteneur non root, sans port publié, volume hôte ni réseau externe. Les fichiers PostgreSQL 15 et les logs résident en mémoire temporaire. Aucune URL ni aucun DSN ne peut être fourni. Les anciennes variables `PUBRUSH_E2E_*` sont refusées.
- **Prévol**. Après initialisation et migration de la base privée, comparer le nom, l’identifiant système PostgreSQL et un aléa de 256 bits du cluster via SQL direct et via le proxy et la dépendance FastAPI `get_db`. La route de preuve existe uniquement dans le processus de test. Avant succès, aucune inscription, mutation REST ou modification SQL de scénario. Les tests négatifs couvrent notamment une autre base au même schéma, un autre cluster, un aléa erroné, les redirections et les secrets.
- **Clôture C3 (exécutions réelles confirmées le 13 décembre 2026)**.
  - **WSS sur Uvicorn réel (`82f59d8` & `5a28ff5`)** : validé en TCP loopback réel sous backpressure (`SO_RCVBUF=4096`) — écrivain unique `pubrush-ws-writer` par socket, ordre/coalescence `UPDATE`/`EXPIRED`/`BARATHON_NEXT_STEP`/`BARATHON_STOPPED` avant `1000`, file bornée (`64`) + saturation (`1013`) isolant le seul pair lent, plafond `1 024` connexions simultanées (fermetures incluses, 1 025e rejetée), révocation `DELETE /participants/{id}` et `DELETE /me` `< 0.5 s` sur transports bloqués sans `PONG` ni commande post-invalidation, réconciliation REST après reconnexion et zéro ressource résiduelle.
  - **Web réseau & PostgreSQL réel** : `web/tests/recette-proxy.test.cjs` + `join-page.test.cjs` (**29/29 PASS** sur PR #6 `82f59d8`, **30/30 PASS** sur PR #8 `5a28ff5`) ; suites PostgreSQL réelles (`test_postgres_real_integration.py`, `test_photo_alembic.py`, `test_photo_adversarial_pg.py`) sur base isolée (**21/21 PASS** sur PR #6 `b1c2d3e4f5a6` et PR #8 `d5a4a8f4e671`).
  - **Harnais Docker E2E isolé (`bash docs/web-pilot-001/run-e2e.sh`)** : 3 défauts du harnais corrigés sans modification applicative (`_network_isolated()` tolérant uniquement les interfaces tunnel noyau Linux inactives `IFF_UP=0`/`IFF_RUNNING=0`/`operstate=down` en mode fail-closed, simulation explicite `navigator.onLine = true` dans Chromium sous `--network none`, `--disable-features=LocalNetworkAccessChecks` limité au navigateur jetable isolé par `--network none` + `_guard_browser`, et sélecteur exact `get_by_text("En direct", exact=True)`). Suite de gardes `test_e2e_qualification_guards.py` : **79/79 PASS** ; exécution complète `bash docs/web-pilot-001/run-e2e.sh` sur le `HEAD` final : **PASS** (prévol positif identité API/SQL, Scénarios 1, 2, 3, rédaction secrets proxy, 0 colonne GPS, nettoyage image/conteneur).
  - **Limites conservées** : `test_staging_launcher_migrates_postgres_with_hostile_pghostaddr` reste ignoré sans `PHOTO_STAGING_TEST_DATABASE_URL` pour préserver le staging existant ; les validations physiques propriétaires antérieures restent historiques.

### 1.3 Résultats antérieurs à C3

- **Suite E2E Chrome + PostgreSQL 15 + proxy privé**. Les scénarios suivants correspondent aux exécutions précédentes. Ils ne valident pas encore le [nouveau harnais](./run-e2e.sh) et sa [suite](./e2e-qualification.py).
  - *Scénario 1 — Révocation effective d'un invité actif* : join `/join/{code}` -> activation GPS (`FRIEND_LOCATION_UPDATE` reçu par l'organisateur, 0 colonne GPS en base PostgreSQL) -> `DELETE /barathons/{id}/participants/{user_id}` -> `FRIEND_LOCATION_EXPIRED` immédiat, écran `Accès interrompu`, `clearWatch` GPS vérifié, `localStorage` vidé, WS fermé `1008` (vérifié côté navigateur via `CloseEvent.code === 1008`) sans reconnexion, `403` sur les endpoints REST (`/barathons/{id}`, `/active-view`, `/my-role`, `/roles`, `/expenses`, `/photo-mystery`, `/timer`), lignes `barathon_participants` et `photo_secure_guests` supprimées — **PASS**.
  - *Scénario 2 — Suppression de compte jetable (`/delete-account` -> `DELETE /me`)* : purge PostgreSQL (`users`, `barathons`, `barathon_stops`, `barathon_participants`, `app_usage_logs`, `password_reset_tokens`), `localStorage` vidé, `FRIEND_LOCATION_EXPIRED` côté pair, fermeture `1008` des sockets actifs (`/ws/me`, `/ws/barathons/{id}`), invalidation JWT (`401` REST, `403`/`1008` WS) — **PASS**.
  - *Scénario 3 — Expiration du chronomètre d'étape (`00:00`)* : le barathon reste `started` après expiration réelle à `00:00`, `POST /next-step` fait progresser proprement vers l'étape 2 et réinitialise le chrono en `Chrono en attente` — **PASS**.
  - *Sécurité & RGPD* : vérification de rédaction des jetons dans les logs proxy (`token=[REDACTED]`, zéro JWT brut) et absence de colonne GPS persistée en base (`0`) — **PASS**.
- **Tests unitaires & statiques vérifiés** :
  - **PR #6 (`feature/web-pilot-001`)** :
    - Backend `pytest` (mode CI `DATABASE_URL=sqlite:///:memory:` / sans base PG PR #8 partagée) : **194 passed, 16 skipped, 0 failed** (inclut diffusion bornée `FRIEND_LOCATION_EXPIRED` avec socket volontairement bloquée sur révocation et `DELETE /me`, et vérification du head Alembic réel `b1c2d3e4f5a6`). *(Note : sur un poste local où `localhost:5432/pubrush_test` est resté estampillé à `d5a4a8f4e671` depuis PR #8, les 2 tests `test_photo_*` ciblant cette base partagée échouent légitimement sur `Can't locate revision 'd5a4a8f4e671'`.)*
    - Mobile `npx tsc --noEmit` : **PASS**.
    - Mobile `node --test tests/*.test.cjs` : **152 passed, 0 failed** (incluant `ux-nav-001.test.cjs` : **10/10** avec le vrai `StackRouter` sans mock `nav.reset`, après correction réelle `navigation.reset` dans `RegisterScreen.tsx` et `LoginScreen.tsx`).
    - Web `npx tsc --noEmit` : **PASS** ; `node --test tests/*.test.cjs` : **29 passed, 0 failed**.
    - `pubrush-k8s/monopod` `unittest` : **30 passed, 0 failed**.
  - **PR #8 (`feat/web-timer-sync-001`)** :
    - Backend `pytest` (suite complète **sans** `--ignore=tests/test_alembic_staging_isolation.py`, incluant garde-fous E2E et vérification du head Alembic réel `d5a4a8f4e671`) : **279 passed, 1 skipped, 0 failed**.
    - Mobile `npx tsc --noEmit` : **PASS**.
    - Mobile `node --test tests/*.test.cjs` : **158 passed, 0 failed** (incluant `bugfix-018.test.cjs` : **34/34**, `active-revocation-and-timer.test.cjs` : **5/5** dont isolation complète des callbacks WSS sur `connectBarathonSocket` et `connectUserSocket`, `timer-reconnect.test.cjs` : **2/2**, `ux-nav-001.test.cjs` : **10/10**).
    - Web `npx tsc --noEmit` : **PASS** ; `node --test tests/*.test.cjs` : **30 passed, 0 failed**.
    - `pubrush-k8s/monopod` `unittest` : **36 passed, 0 failed** (inclut `--keep-migration` et `migration-image` pour rollback non destructif).
  - **Preuve rollback non destructif sur PostgreSQL 15 réel + code `4d2c62c` (hors production)** :
    - Base migrée `b1c2d3e4f5a6` -> `d5a4a8f4e671` avec données `barathon_stops` (`timer_deadline_at`, `timer_paused_at`, `timer_duration_seconds=900`, `timer_version=2`).
    - Reproduction avant correctif : `alembic upgrade head` depuis `4d2c62c` échoue avec `Can't locate revision identified by 'd5a4a8f4e671'` ; `alembic downgrade b1c2d3e4f5a6` détruit les colonnes et données de chronomètre.
    - Après correctif (`--keep-migration` / `migration` sur `d5a4a8f4e671`) : `alembic upgrade head` PR #8 est idempotent (`exit 0`), et le backend `4d2c62c` sert `/health` (`200`), lit/crée/démarre/complète barathons et étapes tout en conservant `alembic_version == 'd5a4a8f4e671'` et 100 % des données `timer_*` intactes.
- **Limites explicites** :
  - Le modal mobile `ActiveParticipantsModal` (ajouté sur PR #8) et l'affichage mobile de l'expiration `00:00` ont été validés par tests unitaires dédiés (`active-revocation-and-timer.test.cjs`) et non rejoués visuellement sur smartphone physique après clôture de la recette propriétaire.
  - Le test `test_staging_launcher_migrates_postgres_with_hostile_pghostaddr` reste ignoré par défaut tant que `PHOTO_STAGING_TEST_DATABASE_URL` n'est pas fourni (pour préserver les bases staging persistantes).
  - L'état de la suspension EAS avant toute fusion sur `main` doit être vérifié explicitement : la PR #13 (`ci/eas-preview-pause`, `770b1bd`) doit être fusionnée sur `main` **et** la variable GitHub Actions `PAUSE_AUTO_EAS_PREVIEW=true` activée sur le dépôt avant tout merge applicatif.

---

## 2. Séquence de livraison Backend-First (sans découpage backend/mobile des PR)

Les PR #6 et PR #8 sont conservées complètes (pas de découpage backend/mobile). Comme les deux PR modifient des fichiers runtime `mobile/` et que le client mobile PR #8 dépend du backend PR #8 (migration Alembic `d5a4a8f4e671`, champs `stop_timer`, routes `/timer` et `DELETE /participants/{user_id}`), la publication automatique EAS Preview sur `main` doit être temporairement suspendue pendant la fenêtre de livraison backend :

1. **Prérequis CI/CD** : fusionner d'abord la PR CI/CD dédiée (`ci/eas-preview-pause`) qui introduit la variable de dépôt explicite et réversible `PAUSE_AUTO_EAS_PREVIEW` dans `.github/scripts/check_mobile_deploy.py` et `.github/workflows/deploy.yml` (sans neutraliser aucun test ni aucune protection de branche).
2. **Activer la suspension EAS automatique** : définir la variable GitHub Actions du dépôt `PAUSE_AUTO_EAS_PREVIEW=true` avant toute fusion de PR #6 / PR #8 sur `main`.
3. **Fusionner PR #6 puis PR #8 sur `main`** *(uniquement sur validation explicite du propriétaire)* :
   - Tous les jobs CI (`run-backend-tests`, `run-mobile-typecheck`, `run-web-typecheck`, `pubrush-k8s/monopod/tests`) s'exécutent normalement.
   - `detect-mobile-changes` renvoie `should_deploy_mobile=false` (`decision=auto_eas_preview_paused`), empêchant toute publication EAS Preview prématurée face à un backend non encore déployé.
4. **Déployer le Backend + Migration Alembic en production K3s** :
   - Vérifier et capturer d'abord l'état réel du cluster K3s cible (mode Monopod `1/1`, stratégie `Recreate`, HPA `1/1`, révision SQL `alembic_version`, digests actifs) puisque le dernier relevé production vérifié date du `2026-12-04`.
   - Construire et pousser l'image backend depuis le SHA `main` qualifié, capturer son digest immuable `@sha256:...` (ne jamais utiliser un tag mutable pour le déploiement ou le rollback), et déployer via la procédure monopod (`pubrush-k8s/monopod`).
   - Appliquer `alembic upgrade head` (via l'`initContainer` `migration` — passage à la révision `d5a4a8f4e671`, migration strictement additive et rétrocompatible avec le client mobile déjà publié).
   - Vérifier `/health`, `GET /barathons/{id}` (`stop_timer`, `participants`) et `/delete-account`.
   - **Ne pas exposer publiquement le pilote web** : maintenir les routes du pilote web non promues/non exposées publiquement tant que le go-live web n'est pas explicitement décidé.
5. **Livrer le Mobile Preview** :
   - Une fois `api.pubrush.com` validé sur `d5a4a8f4e671`, repasser `PAUSE_AUTO_EAS_PREVIEW=false` (ou supprimer la variable) et déclencher explicitement `workflow_dispatch` sur `main` avec `publish_mobile_preview=true` (qui reste soumis à l'ensemble des jobs CI).

---

## 3. Conditions et procédure de Rollback

- **Références vérifiées et disponibilité des artefacts (`WEB-QUALIFICATION-001` du `2026-12-04` & [`docs/CURRENT_STATE.md`](../CURRENT_STATE.md))** :
  - **Backend production de repli (`4d2c62c`, révision Alembic `b1c2d3e4f5a6`, compatible avec le schéma additif `d5a4a8f4e671`)** :
    `baptistebriziou/pubrush-backend@sha256:7ac8623cab93d289a7fa0a2675878979a8d52d0a74023e92bf31fc34bc7d12fc`
  - **Web production (`pubrush-web`, 2/2 Ready)** :
    `baptistebriziou/pubrush-web@sha256:41e1c1fab85bed9fa13863faa4f37d193978b52dc3b52584e9cd5e32aa8ef7d3`
  - **Digest Docker backend PR #8 (requis uniquement si `--migration-image` est passé explicitement)** : **Indisponible avant build/push de livraison** *(à capturer lors du build de livraison ; `--keep-migration` préserve automatiquement le digest `migration` actif déjà déployé)*.
  - **Groupes EAS Preview de repli (`Build #89`, `4d2c62c`, SDK `58.0.0`, runtime `1.0.0`, branche `preview`)** :
    - iOS : groupe `e8e67ef8-f81e-4b1e-b9e4-229acb86ed37` (update `01a18e1f-c104-77e1-bfa5-a3ad88ce3f63`)
    - Android : groupe `497d829e-4eda-4a55-88d8-b407677dac19` (update `01a18e20-34ea-7d98-9766-aa7328fc1e48`)
  - **Groupes EAS Preview post-PR #8** : **Indisponibles avant publication manuelle** (`workflow_dispatch` `publish_mobile_preview=true` sur `main`).
- **Déclencheurs de rollback** :
  - Erreur 5xx récurrente sur `/barathons/*`, `/ws/barathons/*`, `/me` ou `/delete-account` après déploiement backend.
  - Échec de la migration Alembic `d5a4a8f4e671` ou régression critique sur le chronomètre / la révocation en prévisualisation mobile.
- **Rollback Backend / K3s (non destructif, par digest immuable `@sha256:...`)** :
  - **Vérification préalable obligatoire sur cible** : le dernier relevé production vérifié datant du `2026-12-04`, capturer et vérifier l'état réel du cluster K3s (`kubectl`, révision SQL `alembic_version`, digests actifs `backend` et `migration`, Monopod `1/1` / `Recreate` / HPA `1/1`) avant toute exécution de rollback.
  - **Aucun tag mutable** : `rollback-backend.sh` rejette les tags mutables et exige des références immuables `repository@sha256:...`.
  - **Aucun `alembic downgrade`** : ne pas exécuter `alembic downgrade b1c2d3e4f5a6` lors du rollback afin de préserver les colonnes et données de chronomètre de `barathon_stops` (`timer_deadline_at`, `timer_paused_at`, `timer_duration_seconds`, `timer_version`).
  - **Préservation du conteneur `migration` compatible `d5a4a8f4e671`** : la migration `d5a4a8f4e671` ajoute uniquement des colonnes nullables ou à valeur par défaut (`timer_version` avec `server_default='0'`) sur `barathon_stops`, ce qui maintient le code `4d2c62c` compatible sans perte de données. En revanche, ramener l'`initContainer` `migration` sur `4d2c62c` (`b1c2d3e4f5a6`) provoquerait l'échec d'`alembic upgrade head` (`Can't locate revision identified by 'd5a4a8f4e671'`) au redémarrage du pod. Utiliser `--keep-migration` (ou `--migration-image <PR8_BACKEND_DIGEST>` si capturé au build) :
    ```bash
    # Option recommandée : conserve automatiquement le digest immuable actif du conteneur migration (compatible d5a4a8f4e671)
    ./pubrush-k8s/monopod/rollback-backend.sh \
      --context default --namespace default --expected-cluster default \
      --image baptistebriziou/pubrush-backend@sha256:7ac8623cab93d289a7fa0a2675878979a8d52d0a74023e92bf31fc34bc7d12fc \
      --keep-migration

    # Variante avec snapshot pré-PR #8 : ajouter impérativement --keep-migration (ou --migration-image <PR8_BACKEND_DIGEST>) si la base est déjà en d5a4a8f4e671
    # ./pubrush-k8s/monopod/rollback-backend.sh --from-env <snapshot.json> --keep-migration

    # Variante explicite avec le digest backend PR #8 capturé au moment du build/push de livraison :
    ./pubrush-k8s/monopod/rollback-backend.sh \
      --context default --namespace default --expected-cluster default \
      --image baptistebriziou/pubrush-backend@sha256:7ac8623cab93d289a7fa0a2675878979a8d52d0a74023e92bf31fc34bc7d12fc \
      --migration-image <PR8_BACKEND_DIGEST>
    ```
  - *(Exception uniquement en cas d'échec transactionnel pré-migration où `alembic_version` est confirmé encore à `b1c2d3e4f5a6` : un repli complet des deux conteneurs via `--image` ou `--from-env` sans `--keep-migration` reste valide.)*
- **Rollback Mobile EAS Preview** :
  - Réactiver `PAUSE_AUTO_EAS_PREVIEW=true` pour bloquer toute nouvelle publication automatique.
  - Réassigner la branche EAS `preview` vers les groupes sains vérifiés (`Build #89`, `4d2c62c`) documentés dans [`docs/CURRENT_STATE.md`](../CURRENT_STATE.md) :
    ```bash
    cd mobile
    eas update:republish --group e8e67ef8-f81e-4b1e-b9e4-229acb86ed37 --destination-branch preview --non-interactive
    eas update:republish --group 497d829e-4eda-4a55-88d8-b407677dac19 --destination-branch preview --non-interactive
    ```
- **Confinement Web** :
  - Le pilote web n'étant pas exposé publiquement lors de cette phase, aucun retrait d'ingress public n'est requis ; en cas d'activation ultérieure, couper le routage `/join` avant toute intervention backend.
