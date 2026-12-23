# PubRush — Brand Identity 001 — Rushy

Identité graphique officielle **PubRush / Rushy** validée par Baptiste.

## Palette officielle
| Rôle | Nom | Hex |
|---|---|---|
| Fond principal | Bleu nuit | `#020617` |
| Accent principal | Violet | `#7C3AED` |
| Accent dynamique | Rose | `#EC4899` |
| Accent mascotte / CTA invité | Jaune Rushy | `#FBBF24` |
| Texte principal | Ivoire | `#F8FAFC` |
| Texte secondaire | Gris | `#94A3B8` |

## Typographie
- **Titres / Logo** : `Baloo 2 ExtraBold` (fallback arrondi système)
- **Texte & UI** : `Inter` SemiBold / Regular (fallback sans-serif système)

## Centralisation des ressources (`brand/`)
- `brand/tokens.json` : source unique de vérité (palette, typographie, 10 déclinaisons et micro-textes FR).
- `brand/logos/` : logos et monogrammes **vectoriels SVG** (`3.7 Ko` au total).
  - `pubrush-wordmark-dark.svg`
  - `pubrush-wordmark-light.svg`
  - `pubrush-monogram-gradient.svg`
  - `pubrush-monogram-dark.svg`
  - `rushy-wordmark.svg`
- `brand/rushy/` : `rushy-hero` + les **10 déclinaisons officielles** transparentes (PNG pour mobile + WebP optimisé `~30 Ko` chacune, `333.6 Ko` au total pour les 11 WebP).
- `brand/icons/` : icônes iOS (`1024×1024`), Android adaptatives (`foreground`, `background`, `monochrome`), PWA (`192`, `512`, `maskable-512`), `apple-touch-icon` (`180×180`), `favicon.ico` (16/32/48), `favicon.png`, `splash-icon.png`.

## Intégration des 10 déclinaisons de Rushy
| État | Fichier | Contexte Web | Contexte Mobile |
|---|---|---|---|
| Chargement | `rushy-loading` | `MemberSpace`, `/app`, `/app/expenses` | `PlannedScreen`, `PastScreen`, `ExpensesScreen` |
| Recherche de bars | `rushy-searching` | `VenueSearch` (en-tête & aucun résultat) | `Rushy` helper prêt |
| Barathon à venir | `rushy-upcoming` | `/app` (`SpotlightNext`) | `PlannedScreen` (état vide) |
| Barathon en cours | `rushy-active` | `/app` (`SpotlightActive`) | `Rushy` helper prêt |
| Barathon terminé | `rushy-completed` | `GuestBarathon` (célébration fin de parcours), `/app` historique vide | `Rushy` helper prêt |
| Aucun barathon | `rushy-empty` | `/app` (aucun actif / aucun prévu) | `PastScreen` (état vide) |
| Erreur 404 | `rushy-not-found` | `web/src/app/not-found.tsx` | `Rushy` helper prêt |
| Hors ligne | `rushy-offline` | `OfflineBanner` global (`navigator.onLine`) | `Rushy` helper prêt |
| Invitation | `rushy-invite` | `/join`, `/login` (onglet inscription) | `RegisterScreen` |
| Dépenses | `rushy-expenses` | `/app/expenses` | `ExpensesScreen` |

## Animations & Accessibilité
- Animations légères (`bob`, `float`, `cheer`, `wave`) via CSS côté Web et `Animated` (`useNativeDriver: true`) côté Mobile.
- Respect strict de `prefers-reduced-motion: reduce` (Web) et `AccessibilityInfo.isReduceMotionEnabled()` (Mobile).
- Textes alternatifs (`alt` / `accessibilityLabel`) en français sur les illustrations informatives et masquage des illustrations décoratives.

## Verdict
`READY_FOR_VISUAL_REVIEW`
