# PubRush — Brand Identity 001 — Rushy

Identité graphique officielle **PubRush / Rushy** validée par Baptiste.

## Ressources et génération

Les couleurs, familles de caractères, textes et noms de fichiers viennent de [brand/tokens.json](../../brand/tokens.json).
Après modification de `brand/`, lancer `node scripts/sync-brand-assets.mjs` à la racine puis `node scripts/sync-brand-assets.mjs --check`. Versionner les sorties avec leurs sources. La CI vérifie leur concordance.

Le web importe les variables CSS générées et les états TypeScript. Le mobile importe les états et couleurs TypeScript avec des PNG locaux. Les logos SVG utilisent des tracés pour le lettrage et les compositions horizontales et verticales intègrent Rushy en WebP. Inter est utilisé par l’interface web. Les polices web et leurs [licences OFL](../../brand/fonts/LICENSE.md) sont distribuées localement.

## Intégration des 10 déclinaisons de Rushy
| État | Fichier | Contexte Web | Contexte Mobile |
|---|---|---|---|
| Chargement | `rushy-loading` | `MemberSpace`, `/app`, `/app/expenses` | `PlannedScreen`, `PastScreen`, `ExpensesScreen` |
| Recherche de bars | `rushy-searching` | `VenueSearch` (en-tête & aucun résultat) | CreateBarathonMapScreen (recherche) |
| Barathon à venir | `rushy-upcoming` | `/app` (`SpotlightNext`) | `PlannedScreen` (liste renseignée) |
| Barathon en cours | `rushy-active` | `/app` (`SpotlightActive`) | ActiveBarathonHeader |
| Barathon terminé | `rushy-completed` | `GuestBarathon` (célébration fin de parcours), `/app` historique vide | BarathonRecapScreen (terminé) |
| Aucun barathon | `rushy-empty` | `/app` (aucun actif / aucun prévu) | `PastScreen`, `PlannedScreen` (listes vides) |
| Erreur 404 | `rushy-not-found` | `web/src/app/not-found.tsx` | +not-found |
| Hors ligne | `rushy-offline` | Bandeau unique PwaProvider et page de secours | ActiveBarathonHeader (mode sous-sol) |
| Invitation | `rushy-invite` | `/join`, `/login` (onglet inscription) | `RegisterScreen`, `InviteFriendsModal` |
| Dépenses | `rushy-expenses` | `/app/expenses` | `ExpensesScreen`, `BarathonRecapScreen` |

## Animations & Accessibilité
- Animations légères (`bob`, `float`, `cheer`, `wave`) via CSS côté Web et `Animated` (`useNativeDriver: true`) côté Mobile.
- Respect strict de `prefers-reduced-motion: reduce` (Web) et `AccessibilityInfo.isReduceMotionEnabled()` (Mobile).
- Textes alternatifs (`alt` / `accessibilityLabel`) en français sur les illustrations informatives et masquage des illustrations décoratives.

Sur mobile, Rushy reste statique jusqu’à autorisation du mouvement. Les changements de préférence sont suivis pendant toute la durée de montage.

## PWA

Le Service Worker précharge uniquement les WebP hero et offline et les SVG wordmark sombre et monogramme dégradé. Les requêtes d’installation excluent les identifiants et les redirections. Les navigations restent réseau uniquement avec une page de secours 503 hors connexion. Aucun ajout au cache pendant les parcours utilisateur.

Pour renouveler ces fichiers, incrémenter la version de `BRAND_CACHE` dans `web/public/sw.js` et adapter la version attendue dans `web/tests/pwa-browser.cjs`. La mise à jour attend la fermeture des onglets contrôlés avant de supprimer les anciennes versions du cache de marque.
