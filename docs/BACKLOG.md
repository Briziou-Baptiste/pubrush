# PubRush — Backlog Priorisé

**Mis à jour :** 11 décembre 2026 *(remplace l'ancien backlog de préparation du 30 octobre)*.

## Priorité 0 — Stabilisation & Livraisons en Cours
- [ ] **PR #6 (`feature/web-pilot-001`)** : Revue finale et recette physique (iPhone Safari + Android Chrome + Gate 0 Expo Go SDK 58) avant tout merge dans `main`.
- [ ] **`WEB-SECURITY-001` & Next.js** : Migrer la session invitée vers cookie `HttpOnly` + ticket WSS éphémère et mettre à jour `next@16.4.2` avant toute ouverture publique du pilote web.
- [ ] **Navigation mobile post-inscription (`ux-nav-001` / `RegisterScreen`)** : Corriger la régression `router.replace('/home')` dans `RegisterScreen.tsx:38` et les mocks `@expo/vector-icons` / `router` dans `mobile/tests/ux-nav-001.test.cjs`.
- [ ] **Photo Mystère** : Décider de l'activation contrôlée (`PHOTO_MYSTERY_ENABLED` + allowlist + secret `PHOTO_AES_KEY` / staging) après recette physique.

## Priorité 1 — Qualité, CI & Stores
- [ ] **CI Python 3.11 & CI Web** : Intégrer `python-version: '3.11'` (PR #6 `009a767`) dans `main` et ajouter un job de build/déploiement `pubrush-web` dans `.github/workflows/deploy.yml`.
- [ ] **ESLint Mobile & Web** : Résoudre `react-hooks/set-state-in-effect` (`ActiveBarathonMap`, `ReplaceOrAddStopModal`, `useActiveBarathonTracking`) côté mobile, et `&apos;` / typages `any` dans les écrans admin web.
- [ ] **EAS Build, Credentials & Soumission Stores** : Configurer Apple Team sur `pubrush-tester`, enregistrer les UDID, générer les binaires (`eas build --profile production`) et suivre `docs/store/RELEASE_CHECKLIST.md`.

## Priorité 2 — Évolutivité
- [ ] **Redis Pub/Sub & Rate Limiter distribué** : Déployer Redis (> 1 000 utilisateurs simultanés) avant toute réactivation du backend K8s multi-pod.
- [ ] **Observabilité** : Configurer Sentry DSN et métriques Prometheus sur l'API FastAPI.
