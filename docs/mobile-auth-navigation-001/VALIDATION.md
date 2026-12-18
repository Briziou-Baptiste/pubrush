# MOBILE-AUTH-NAVIGATION-001 — Validation Physique & Intégration

## Contexte
Sur Expo Router SDK 58 (`~58.0.26`), `BaseRouter` rejette les actions `RESET` partielles (sans `key`, `routeNames`, `routeKeySeq` et `stale: false`) lors des transitions d'authentification (`LoginScreen`, `RegisterScreen`, `ResetPasswordScreen`), de déconnexion (`HomeScreen`) et de retour à froid (`_layout.tsx`).

## Correctif retenu
Remplacement des appels `navigation.reset(...)` / `CommonActions.reset(...)` par la navigation native Expo Router (`replaceRootRoute` / `router.replace(routeToHref(...))` avec `canDismiss()` + `dismissAll()`), sans émission d'action `RESET`.

## Validation physique utilisateur
- **Appareil / Runtime** : iPhone physique via Expo Go SDK 58 (Metro `8082`).
- **Résultat** : Recette physique réussie — l'erreur `RESET` vers `home` ne se reproduit plus lors de la connexion.
- **Compatibilité `main` (`2650bb0`)** : Aucun conflit ni modification sur `mobile/` entre `4d1adaf` et `2650bb0`.
- **TypeScript (`npx tsc --noEmit`)** : 0 erreur sur les fichiers modifiés ; seule l'erreur préexistante sur `src/constants/theme.ts:6` (`@/global.css`), déjà présente sur `origin/main` (`2650bb0`), subsiste.
- **Tests de non-régression** : `node --test tests/ux-nav-001.test.cjs` — **13/13** passent.
