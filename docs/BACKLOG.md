# PubRush — Backlog Priorisé & Roadmap Produit

**Mis à jour :** 13 décembre 2026 *(réconcilié avec [docs/product-roadmap-001/REPORT.md](product-roadmap-001/REPORT.md) et arbitrages propriétaire)*.

## 1. Validé (`4d2c62c`) & En Cours
- **Validé :** `P0-1` à `P0-4`, `BUGFIX-018`, `UX-019`, `WEB-FEASIBILITY-001`, `WEB-QUALIFICATION-001`.
- **En cours :**
  - [ ] **`P0-5` & `WEB-PILOT-001` (PR #6 `feature/web-pilot-001`)** : finaliser recette physique (`G0` Expo Go + 4/10 scénarios restants) avant merge.
  - [ ] **`CHRONO-SYNC-001` (PR #8 `feat/web-timer-sync-001`)** : chronomètre serveur persistant Mobile/Web (`PARTIAL` — valider PostgreSQL réel + recette physique après PR #6).
  - [ ] **`fix/chrono-stable`** : préserver et intégrer le test de reconnexion chrono local.
  - **Code en prod OFF :** `PHOTO-001` (`PHOTO_MYSTERY_ENABLED=false`) — décider activation contrôlée après recette physique.

## 2. Pré-ouverture Publique (Priorité Immédiate — Vague 0)
- [ ] **`INVITE-CONTROL-001`** : contrôle des invitations à **3 modes configurables** (`manual_approval` **par défaut**, `open_code`, `closed`) + délégation via `BarathonParticipant.role='co_host'`.
- [ ] **`OPS-K8S-CI-001`** : aligner manifestes K8s monopod `1/1`, CI Python `3.11` (gating EAS Preview pour éviter publications sur docs), job build/deploy `pubrush-web` et staging.
- [ ] **`OPS-PERF-MEASURE-001`** : instrumenter et mesurer (`ws.py`, `WSManager`, Traefik `100 req/min/IP`) + Sentry filtré sans GPS avant toute optimisation.
- [ ] **`SEC-WEB-AUTH-001`** : auth web cookie `HttpOnly` + ticket WSS court, mise à jour `next@16.4.2` et `Idempotency-Key` sur `offlineSync.service.ts`.
- [ ] **`MOB-NAV-FIX-001`** : route mobile `join/[code]`, correctif pile `RegisterScreen.tsx:38` et mock `mobile/tests/ux-nav-001.test.cjs`.

## 3. Vagues Suivantes (Post-sécurisation)
1. **Vague 1 — Soirée & Accessibilité :** Mode Soirée/Nuit OLED, WCAG AA et navigation piétonne multi-apps (`UX-NIGHT-NAV-001` / `IMP-03` + `IMP-04a`, sans `PMTiles`).
2. **Vague 2 — Parité Web & Boucle Virale :** Organisateur Web (`IMP-11`), PWA installable (`IMP-10`), Rattrapage Express & statuts (`IMP-06`), Dépenses Web 2.0 (`IMP-05`), Photo Mystère Web (`IMP-13`), Pings/Micro-votes WS (`IMP-08`), Souvenirs 9:16 J+1 (`IMP-12`) et Retour en sécurité (`IMP-07`).
3. **Qualité continue :** nettoyage ESLint (`react-hooks/set-state-in-effect` mobile ; `&apos;` / `any` admin web).

## 4. Backlog Long Terme
- [ ] **`IMP-04b` (`PMTiles`)** : reporté après validation physique du fond cartographique actuel de la PR #6.
- [ ] **`P0 bis` (Stores) & `IMP-19`** : Apple Team `pubrush-tester`, UDID, `eas build --profile production`, Universal Links et `docs/store/RELEASE_CHECKLIST.md`.
- [ ] **`IMP-18` (BDE/Festival & Monétisation)** : Passeport d'étapes, broadcast staff, offres B2B2C/Pass ponctuels conformes Loi Évin.
- [ ] **`IMP-22b` / `IMP-16`** : Valkey multi-pod K3s (> 500–800 WS mesurés) et Push VAPID/Expo.
