# PubRush — Backlog Priorisé

**Mis à jour :** 11 décembre 2026 *(remplace l'ancien backlog de préparation du 30 octobre)*.

## Priorité 0 — Stabilisation & Livraisons en Cours
- [ ] **PR #6 (`feature/web-pilot-001`)** : Revue finale et recette physique (iPhone Safari + Android Chrome + Gate 0 Expo Go SDK 58) avant tout merge dans `main`.
- [ ] **`WEB-SECURITY-001` & Next.js** : Migrer la session invitée vers cookie `HttpOnly` + ticket WSS éphémère et mettre à jour `next@16.4.2` avant toute ouverture publique du pilote web.
- [ ] **Navigation mobile post-inscription (`ux-nav-001` / `RegisterScreen`)** : Corriger la régression de navigation et le test `mobile/tests/ux-nav-001.test.cjs` sous Node 24 (`@expo/vector-icons` ESM).
- [ ] **Photo Mystère** : Décider de l'activation contrôlée (`PHOTO_MYSTERY_ENABLED` + allowlist + secret `PHOTO_AES_KEY` / staging) après recette physique.

## Priorité 1 — Qualité, CI & Stores
- [ ] **CI Python 3.11** : Intégrer l'alignement `python-version: '3.11'` (présent dans PR #6 `009a767`) dans `main`.
- [ ] **ESLint Mobile & Web** : Résoudre les avertissements hooks (`ActiveBarathon*`) et typages/entités admin.
- [ ] **Builds Natifs & Stores** : Finaliser credentials Apple/Google et suivre `docs/store/RELEASE_CHECKLIST.md` pour soumission native.

## Priorité 2 — Évolutivité
- [ ] **Redis Pub/Sub & Rate Limiter distribué** : Prérequis obligatoire avant de réactiver le backend K8s multi-pod (> 1 replica).
- [ ] **CI Web & Observabilité** : Job de build Docker `pubrush-web`, configuration Sentry DSN et métriques Prometheus.
