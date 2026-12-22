# PubRush — Backlog Priorisé & Roadmap Produit

**Mis à jour :** 14 décembre 2026 *(clôture `VPS-RESOURCE-OPTIMIZATION-005` après fusion PR #14 `1502623`)*.

## 1. Validé & Fusionné sur `main`
- **Validé & en prod (`4d2c62c`) :** `P0-1` à `P0-4`, `BUGFIX-018`, `UX-019`, `WEB-FEASIBILITY-001`, `WEB-QUALIFICATION-001`.
- **Fusionné sur `main` (`690e5d9`, en attente de livraison Backend-First) :**
  - `OPS-K8S-CI-001` (socle CI/CD : Python `3.11` + gating EAS Preview PR #10, pause réversible `PAUSE_AUTO_EAS_PREVIEW` PR #13, rollback non destructif `--keep-migration`).
  - Mise à jour sécurité Next.js `16.4.6` (PR #11).
  - `WEB-PILOT-001` (PR #6) : pilote invité web (`/join`, `/join/[code]`, MapLibre OpenFreeMap Dark, GPS monotone C4, WSS sérialisé/borné, correctif pile `RegisterScreen` / `ux-nav-001`).
  - `CHRONO-SYNC-001` / `WEB-TIMER-SYNC-001` (PR #8) : chronomètre serveur persistant Mobile/Web (`d5a4a8f4e671`), `ActiveParticipantsModal` et harnais E2E Docker isolé (`docs/web-pilot-001/run-e2e.sh`).
- **Code en prod OFF :** `PHOTO-001` (`PHOTO_MYSTERY_ENABLED=false`) — décider activation contrôlée après recette physique.

## 2. Livraison Immédiate & Pré-ouverture Publique (Vague 0)
- [ ] **Livraison Backend-First (`main` -> K3s + EAS Preview)** :
  1. Vérifier l'état K3s en direct, déployer l'image backend `main` par digest immuable `@sha256:...` via `pubrush-k8s/monopod` et appliquer `alembic upgrade head` (`d5a4a8f4e671`).
  2. Maintenir le pilote web confiné (non exposé publiquement).
  3. Après validation `api.pubrush.com`, repasser `PAUSE_AUTO_EAS_PREVIEW=false` et déclencher `workflow_dispatch` (`publish_mobile_preview=true`).
- [ ] **`fix/chrono-stable` (local)** : réconcilier/nettoyer le travail local résiduel sur `mobile/tests/timer-reconnect.test.cjs` après bascule sur `main`.
- [ ] **`INVITE-CONTROL-001` *(Prochaine priorité)*** : contrôle des invitations à **3 modes configurables** (`manual_approval` **par défaut**, `open_code`, `closed`) + délégation via `BarathonParticipant.role='co_host'`.
- [ ] **`SEC-WEB-AUTH-001`** : auth web cookie `HttpOnly` + ticket WSS court (`POST /auth/ws-ticket`) et `Idempotency-Key` sur `offlineSync.service.ts` *(Next.js `16.4.6` déjà livré par PR #11 ; vérification isolée `bf938c2` : pas de fuite JWT WSS dans les logs backend Uvicorn grâce à `SensitiveDataFilter`, mais risque structurel `?token=` en query string + prérequis proxy `Origin` / `Forwarded` / routage / probes avant ouverture web VPS)*.
- [ ] **`OPS-PERF-MEASURE-001`** : instrumenter et mesurer (`ws.py`, `WSManager`, Traefik `100 req/min/IP`) + Sentry filtré sans GPS avant toute optimisation.
- [ ] **`OPS-K8S-CI-001` (reliquat)** : job build/deploy `pubrush-web` sur `pubrush.com` via Traefik (sans Tailscale ni proxy temporaire, sous réserve des prérequis probes/routage/`Origin`/`Forwarded`) et staging *(alignement manifestes `1/1` clôturé par PR #14)*.
- [ ] **`MOB-NAV-FIX-001` (reliquat)** : route mobile `join/[code]` *(correctif pile `RegisterScreen` et `ux-nav-001` déjà fusionnés via PR #6)*.

## 3. Vagues Suivantes (Post-sécurisation)
1. **Vague 1 — Soirée & Accessibilité :** Mode Soirée/Nuit OLED, WCAG AA et navigation piétonne multi-apps (`UX-NIGHT-NAV-001` / `IMP-03` + `IMP-04a`, sans `PMTiles`).
2. **Vague 2 — Parité Web & Boucle Virale :**
   - **`WEB-UX-001`** *(consigné, non implémenté)* : modernisation des composants, tableau de bord compact, historique synthétique, calendriers, sélecteurs horaires, menus, formulaires, navigation et ergonomie responsive.
   - **`WEB-MAP-001`** *(consigné, non implémenté)* : parité avec la recherche géographique mobile, bars à proximité, carte interactive pendant la création, réorganisation du parcours et estimation des trajets (en réutilisant les composants et API existants).
   - Organisateur Web (`IMP-11`), PWA installable (`IMP-10`), Rattrapage Express & statuts (`IMP-06`), Dépenses Web 2.0 (`IMP-05`), Photo Mystère Web (`IMP-13`), Pings/Micro-votes WS (`IMP-08`), Souvenirs 9:16 J+1 (`IMP-12`) et Retour en sécurité (`IMP-07`).
3. **Qualité continue :** nettoyage ESLint (`react-hooks/set-state-in-effect` mobile ; `&apos;` / `any` admin web).

## 4. Backlog Long Terme
- [ ] **`IMP-04b` (`PMTiles`)** : reporté après retours terrain du fond cartographique MapLibre OpenFreeMap.
- [ ] **`P0 bis` (Stores) & `IMP-19`** : Apple Team `pubrush-tester`, UDID, `eas build --profile production`, Universal Links et `docs/store/RELEASE_CHECKLIST.md`.
- [ ] **`IMP-18` (BDE/Festival & Monétisation)** : Passeport d'étapes, broadcast staff, offres B2B2C/Pass ponctuels conformes Loi Évin.
- [ ] **`IMP-22b` / `IMP-16`** : Valkey multi-pod K3s (> 500–800 WS mesurés) et Push VAPID/Expo.

### PRIVATE-BETA-READINESS-001 / BACKUP-SECURITY — Suivi consolidé (22/12/2026)
- [x] **ORS** : PR #28 (`chore/ors-prod-config`) fusionnée sur `main` (`cd132a25240231d26d4c1e504e7181a6f4c33011`) — `pubrush-k8s/pubrush-config.yaml` conserve `OPENROUTESERVICE_ENABLED: "false"` par défaut ; `pubrush-k8s/production/pubrush-config.yaml` versionne `"true"` sans clé réelle (CI verte, aucun `kubectl apply` requis).
- [ ] **Sauvegardes (image qualifiée, activées, transfert SSH/tar, première restauration automatisée validée)** : **premier cycle naturel restant à vérifier** le 23/12/2026 — contrôler le Job `pubrush-db-backup-*` (`03:30 UTC` / `04:30 CET`) et le pull `launchd` (`06:00 CET`). PR #29 (CI `51107859600`, `51109888430`, `51111930231`, `51127304695` `SUCCESS` ; correctif C4 finalization en cours de contre-revue, **non encore déployé en production** ; compatible `main` `e13465f` / PR #30).
- [ ] **Travaux différés** : alertes Telegram (mutualisation sans modifier TradingSimulator) et 2e copie externe sécurisée de `pubrush-restore.agekey` (hors Mac, jamais sur le VPS).
- [ ] **Option D** : implémentation Codex à valider avant toute modification Traefik.
