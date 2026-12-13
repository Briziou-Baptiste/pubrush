# Qualification finale & Runbook Backend-First — WEB-PILOT-001 (PR #6) / WEB-TIMER-SYNC-001 (PR #8)

Date : 2026-12-13  
Référence `main` au moment de la qualification : `b389e405` (inclut PR #10 CI/CD gate Python 3.11 + Expo Preview et PR #11 Next.js `16.4.6`).

---

## 1. Distinction stricte des preuves

### 1.1 Validations physiques acquises du propriétaire *(conservées, aucune nouvelle recette manuelle)*
- **PR #6 (`feature/web-pilot-001`)** : G0, connexion invité web, partage GPS temps réel, cartographie, synchronisation des étapes, verrouillage, reconnexion, accueil, Photo Mystère et clôture — **PASS**.
- **PR #8 (`feat/web-timer-sync-001`)** : démarrage, pause, reprise, prolongation, arrivée tardive, verrouillage, reconnexion, fermeture/réouverture, changement d'étape et notifications — **PASS**.

### 1.2 Contrôles automatisés reproductibles
- **Suite E2E Chrome + PostgreSQL 15 + Docker non-root** : archivée et expurgée de tout secret/chemin local dans [`docs/web-pilot-001/e2e-qualification.py`](./e2e-qualification.py).
  - *Scénario 1 — Révocation effective d'un invité actif* : join `/join/{code}` -> activation GPS (`FRIEND_LOCATION_UPDATE` reçu par l'organisateur, 0 colonne GPS en base PostgreSQL) -> `DELETE /barathons/{id}/participants/{user_id}` -> `FRIEND_LOCATION_EXPIRED` immédiat, écran `Accès interrompu`, `clearWatch` GPS vérifié, `localStorage` vidé, WS fermé `1008` sans reconnexion, `403` sur les endpoints REST (`/barathons/{id}`, `/active-view`, `/my-role`, `/roles`, `/expenses`, `/photo-mystery`, `/timer`), lignes `barathon_participants` et `photo_secure_guests` supprimées — **PASS**.
  - *Scénario 2 — Suppression de compte jetable (`/delete-account` -> `DELETE /me`)* : purge PostgreSQL (`users`, `barathons`, `barathon_stops`, `barathon_participants`, `app_usage_logs`, `password_reset_tokens`), `localStorage` vidé, `FRIEND_LOCATION_EXPIRED` côté pair, fermeture `1008` des sockets actifs (`/ws/me`, `/ws/barathons/{id}`), invalidation JWT (`401` REST, `1008`/`401` WS) — **PASS**.
  - *Scénario 3 — Expiration du chronomètre d'étape (`00:00`)* : le barathon reste `started` après expiration réelle à `00:00`, `POST /next-step` fait progresser proprement vers l'étape 2 et réinitialise le chrono en `Chrono en attente` — **PASS**.
  - *Sécurité & RGPD* : vérification de rédaction des jetons dans les logs proxy (`token=[REDACTED]`, zéro JWT brut) et absence de colonne GPS persistée en base (`0`) — **PASS**.
- **Tests unitaires & statiques vérifiés** :
  - **PR #6 (`feature/web-pilot-001`)** :
    - Backend `pytest` (`--ignore=tests/test_alembic_staging_isolation.py`) : **201 passed, 0 failed**.
    - Mobile `npx tsc --noEmit` : **PASS**.
    - Mobile `node --test tests/*.test.cjs` : **152 passed, 0 failed** (incluant `ux-nav-001.test.cjs` : **10/10** après ajout des mocks `@expo/vector-icons` et `expo-router.router.replace` dans le harnais de test, sans modification applicative).
    - Web `npx tsc --noEmit` : **PASS**.
    - `pubrush-k8s/monopod` `unittest` : **30 passed, 0 failed**.
  - **PR #8 (`feat/web-timer-sync-001`)** :
    - Backend `pytest` (`--ignore=tests/test_alembic_staging_isolation.py`) : **212 passed, 0 failed**.
    - Mobile `npx tsc --noEmit` : **PASS**.
    - Mobile `node --test tests/*.test.cjs` : **156 passed, 0 failed** (incluant `bugfix-018.test.cjs` : **34/34** après hydratation réelle via `loadBarathon()` sans indices `useState` positionnels, `active-revocation-and-timer.test.cjs` : **3/3**, `timer-reconnect.test.cjs` : **2/2**, `ux-nav-001.test.cjs` : **10/10**).
    - Web `npx tsc --noEmit` : **PASS**.
    - `pubrush-k8s/monopod` `unittest` : **30 passed, 0 failed**.
- **Limites explicites** :
  - Le modal mobile `ActiveParticipantsModal` (ajouté sur PR #8) et l'affichage mobile de l'expiration `00:00` ont été validés par tests unitaires dédiés (`active-revocation-and-timer.test.cjs`) et non rejoués visuellement sur smartphone physique après clôture de la recette propriétaire.
  - `test_alembic_staging_isolation.py` est volontairement exclu des runs locaux pour ne pas altérer les bases staging persistantes.

---

## 2. Séquence de livraison Backend-First (sans découpage backend/mobile des PR)

Les PR #6 et PR #8 sont conservées complètes (pas de découpage backend/mobile). Comme les deux PR modifient des fichiers runtime `mobile/` et que le client mobile PR #8 dépend du backend PR #8 (migration Alembic `d5a4a8f4e671`, champs `stop_timer`, routes `/timer` et `DELETE /participants/{user_id}`), la publication automatique EAS Preview sur `main` doit être temporairement suspendue pendant la fenêtre de livraison backend :

1. **Prérequis CI/CD** : fusionner d'abord la PR CI/CD dédiée (`ci/eas-preview-pause`) qui introduit la variable de dépôt explicite et réversible `PAUSE_AUTO_EAS_PREVIEW` dans `.github/scripts/check_mobile_deploy.py` et `.github/workflows/deploy.yml` (sans neutraliser aucun test ni aucune protection de branche).
2. **Activer la suspension EAS automatique** : définir la variable GitHub Actions du dépôt `PAUSE_AUTO_EAS_PREVIEW=true` avant toute fusion de PR #6 / PR #8 sur `main`.
3. **Fusionner PR #6 puis PR #8 sur `main`** *(uniquement sur validation explicite du propriétaire)* :
   - Tous les jobs CI (`run-backend-tests`, `run-mobile-typecheck`, `run-web-typecheck`, `pubrush-k8s/monopod/tests`) s'exécutent normalement.
   - `detect-mobile-changes` renvoie `should_deploy_mobile=false` (`decision=auto_eas_preview_paused`), empêchant toute publication EAS Preview prématurée face à un backend non encore déployé.
4. **Déployer le Backend + Migration Alembic en production K3s** :
   - Construire et déployer l'image backend depuis le SHA `main` qualifié via la procédure monopod (`pubrush-k8s/monopod`).
   - Appliquer `alembic upgrade head` (passage à la révision `d5a4a8f4e671` — migration strictement additive et rétrocompatible avec le client mobile déjà publié).
   - Vérifier `/health`, `GET /barathons/{id}` (`stop_timer`, `participants`) et `/delete-account`.
   - **Ne pas exposer publiquement le pilote web** : maintenir les routes du pilote web non promues/non exposées publiquement tant que le go-live web n'est pas explicitement décidé.
5. **Livrer le Mobile Preview** :
   - Une fois `api.pubrush.com` validé sur `d5a4a8f4e671`, repasser `PAUSE_AUTO_EAS_PREVIEW=false` (ou supprimer la variable) et déclencher explicitement `workflow_dispatch` sur `main` avec `publish_mobile_preview=true` (qui reste soumis à l'ensemble des jobs CI).

---

## 3. Conditions et procédure de Rollback

- **Déclencheurs de rollback** :
  - Erreur 5xx récurrente sur `/barathons/*`, `/ws/barathons/*`, `/me` ou `/delete-account` après déploiement backend.
  - Échec de la migration Alembic `d5a4a8f4e671` ou régression critique sur le chronomètre / la révocation en prévisualisation mobile.
- **Rollback Backend / K3s** :
  - Utiliser le script de rollback monopod (`pubrush-k8s/monopod`) vers le tag d'image backend précédent validé.
  - La migration `d5a4a8f4e671` ajoute uniquement des colonnes nullables / défaut sur `barathon_stops` (`timer_deadline_at`, `timer_paused_at`, `timer_duration_seconds`, `timer_version`) : le code backend précédent reste compatible sans perte de données ; si un downgrade schéma strict est requis, exécuter `alembic downgrade b1c2d3e4f5a6` après arrêt du trafic d'écriture.
- **Rollback Mobile EAS Preview** :
  - Réactiver `PAUSE_AUTO_EAS_PREVIEW=true` pour bloquer toute nouvelle publication automatique.
  - Republier ou réassigner la branche EAS `preview` vers le groupe de mise à jour antérieur sain documenté dans `docs/CURRENT_STATE.md`.
- **Confinement Web** :
  - Le pilote web n'étant pas exposé publiquement lors de cette phase, aucun retrait d'ingress public n'est requis ; en cas d'activation ultérieure, couper le routage `/join` avant toute intervention backend.
