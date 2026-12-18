# PubRush — WEB-MAP-001 Qualification

- **Base commit**: `347602d757a5dbf4ee9d6e54c37d6c751c711372` (merge PR #22 `feat/web-ux-001`, CI post-merge `50380014015` verte)
- **Branch**: `feat/web-map-001`
- **Main worktree preserved**: `fix/chrono-stable` intact
- **Scope**: Recherche géographique, carte interactive MapLibre et parcours piétons pour la création (`/app/create`) et la planification (`/app/planned/[id]`), header mobile compact (`61 px`). Aucun déploiement VPS/EAS, aucun lot 4–5, aucun service payant.
- **Verdict**: `READY_FOR_INDEPENDENT_REVIEW`

## 1. Implémentation livrée

- **Services réutilisés / adaptés** :
  - `web/src/lib/barathon/routing.ts` : port fidèle de `mobile/src/features/create_barathon/services/routing.service.ts` (`createWalkingRouter`, file d’attente 1 100 ms, timeout 5 s, cache 5 min, `isSameVenue`, `optimizeStopOrder`, `summarizeRoute`). Routage OSRM/FOSSGIS désactivé par défaut en production (`NEXT_PUBLIC_WALKING_ROUTING_ENABLED !== "true"`).
  - `web/src/lib/barathon/citySearch.ts` : autocomplétion ville Photon (free OSM, `referrerPolicy: "no-referrer"`, timeout 5 s) avec catalogue local de 16 villes françaises en secours et mémorisation de la seule préférence de ville (`pubrush:preferred-city:v1`).
- **Composants UI/carte** :
  - `web/src/components/planning/PlanningMap.tsx` : carte interactive MapLibre dédiée à la planification (marqueurs distincts candidats vs étapes numérotées, ajout/retrait depuis popups, surlignage bidirectionnel, segments pleins `walking` vs pointillés `straight_line`, attribution sombre sans chevauchement). `GuestBarathonMap.tsx` et son pare-feu de périmètre restent intacts.
  - `web/src/components/planning/VenueSearch.tsx` : sélecteur de ville avec autocomplétion clavier, recherche contextuelle (`lat`/`lon`), ancrage (`Ville`, `Zone visible`, `Dernier bar`, `Ma position`), consentement explicite géolocalisation (RAM uniquement), rayon configurable (`400 m` à `2 km`), `AbortController` + garde contre réponses obsolètes, notices de mode dégradé.
  - `web/src/components/planning/RouteTimeline.tsx` : chronologie des étapes avec distances/durées par segment et total, distinction explicite `Piéton réel` vs `Estimation (vol d’oiseau)`, glisser-déposer + alternatives accessibles (`Monter`, `Descendre`, `Retirer`), optimisation approximative optionnelle.
  - `web/src/components/MemberSpace.tsx` : header mobile compact (`61 px`) avec logo + avatar + menu regroupant navigation secondaire et administration.
- **Pages mises à jour** :
  - `web/src/app/app/create/page.tsx` : étape 0 avec aperçu contextuel desktop ; étape 1 centrée sur la carte (tabs rapides sur mobile) ; étape 2 récapitulatif + chronologie + carte.
  - `web/src/app/app/planned/[id]/page.tsx` : carte interactive + chronologie des étapes, distances et durées.
- **Delta Traefik préparé (non appliqué en production)** :
  - `docs/sec-web-auth-001/traefik-web-recette.yaml` : ajout de `Path(\`/api/bars/nearby\`)`.
  - Détails et vérification des fournisseurs : [traefik-delta.md](traefik-delta.md).

## 2. Vérifications exécutées

| Vérification | Résultat |
|---|---|
| `cd web && npx tsc --noEmit` | **PASS** (0 erreur) |
| `cd web && npx eslint <fichiers modifiés>` | **PASS** (0 erreur, 3 warnings préexistants `exhaustive-deps` sur refs cleanup MapLibre) |
| `cd web && npm run build` | **PASS** (20/20 routes générées) |
| `TZ=Europe/Paris node --test tests/map-routing.test.cjs tests/datetime-dst.test.cjs tests/invite-admission.test.cjs tests/stability-001.test.cjs` | **PASS** (14/14) |
| Playwright desktop `1280px` & mobile `390/375/320px` | **PASS** (8/8 checks fonctionnels, **0 overflow** sur 9 vues) |
| Header mobile mesuré (`390px`) | **61 px** (cible 56–64 px) |
| Mode dégradé `/bars/nearby` 404 | **PASS** (message clair, recherche texte maintenue) |
| Consentement géolocalisation & `localStorage` | **PASS** (invite explicite, aucune clé GPS stockée) |

## 3. Captures finales (dossier permanent Finder)

`/Users/baptistebriziou/Documents/PubRush-WEB-MAP-001/screenshots/`

- `01-create-step0-desktop.png`
- `02-create-step1-map-desktop.png`
- `03-create-step2-recap-desktop.png`
- `04-planned-42-desktop.png`
- `05-planned-42-mobile-390.png`
- `06-mobile-menu-390.png`
- `07-create-step1-mobile-search-390.png`
- `08-create-step1-mobile-map-390.png`
- `09-planned-42-openfreemap-real.png` (fond réel OpenFreeMap Dark + attributions)

## 4. Correctif C1

- `web/tests/planning.cjs` : sélecteur `Nom du bar` aligné sans affaiblir les assertions existantes.
- `.github/workflows/deploy.yml` : ajout obligatoire de `(cd web && node --test tests/map-routing.test.cjs)` dans la CI standard.
- `web/src/components/planning/VenueSearch.tsx` : invalidation immédiate des requêtes/résultats au changement de ville/rayon/ancrage, restauration de préférence de ville en mode contrôlé et non contrôlé, minimisation GPS à 3 décimales (~110 m), disclosure explicite des transmissions externes, `disableDuplicates={false}` en mode remplacement.
- `web/src/lib/barathon/citySearch.ts` : identifiant géographique (`id`) et contexte administratif (`county`, `region`, `country`) pour distinguer les communes homonymes.
- `web/src/lib/barathon/routing.ts` & `RouteTimeline.tsx` : `isPartial` explicite (aucun total partiel présenté comme complet), `optimizeStopOrder` garanti non dégradant (Haversine) et préservant départ/propriétés.
- `web/src/components/planning/PlanningMap.tsx` : stabilisation des marqueurs/popups/focus (mutation CSS en place au surlignage) et légendes distinctes (réel / estimé / indisponible).
- `backend/app/api/routes/bars.py` & `backend/app/core/logging_filter.py` : bornes de paramètres (`q <= 120`, `lat/lon` appairés et finis, `max_travel_time_minutes <= 30`), cache `NEARBY_CACHE` thread-safe avec TTL indépendant du routage réel (les échecs de routage quand activé restent non cachés), sémaphore de concurrence + rate limit global, redaction des coordonnées dans les logs Uvicorn/applicatifs.
- `docs/web-map-001/traefik-delta.md` : `openrouteservice` documenté comme candidat futur (non intégré, aucune inscription/facturation).

## 5. Correctif C2

- **Contexte de recherche** : invalidation centralisée autour de `searchContextKey` (`city.id | anchor | coordSource | coordKey | radiusMinutes | query`) dans `VenueSearch.tsx`. Annulation immédiate + double vérification `seq` et `requestContextKey` avant toute publication. Scénario « recherche Lyon retardée + autorisation GPS » vérifié en Playwright (`staleVisible: false`).
- **Confidentialité & rétention** : provenance explicite `coord_source` (`city`/`viewport`/`stop`/`gps`). Politique conservatrice côté serveur : **aucun cache** pour `coord_source=gps` ou provenance absente/inconnue. Purge TTL proactive via `places_cache_purge_watcher` dans `backend/app/core/lifespan.py` (toutes les 60 s, sans lecture ni saturation). Distinction explicite garanties PubRush vs rétention externe dans `traefik-delta.md`.
- **Budgets fournisseurs & proxy Photon** : classe `ProviderBudget` par fournisseur (`photon`, `overpass`, `osrm`, `google`) avec concurrence, débit, budget journalier UTC, timeout et tentatives max appliqués sur chaque appel HTTP effectif. Endpoint authentifié `GET /bars/cities` centralisant l’autocomplétion Photon (`directPhotonCalls: 0` côté navigateur) et delta Traefik minimal ajouté dans `traefik-web-recette.yaml`.
- **P2 résiduels** :
  - Pied de page de création : affiche `Partiel · ...`, `Distance et durée indisponibles`, ou `(piéton)` / `(estimation)` / `(mixte)`.
  - Déduplication des communes strictement par identifiant géographique fiable (`osm:*` distincts jamais fusionnés) dans `mergeCityResults`.
  - Navigation clavier WAI-ARIA sur les onglets mobiles (`ArrowLeft`, `ArrowRight`, `Home`, `End`, `tabIndex` itinérant, `aria-controls` / `role="tabpanel"`).
- **Preuves locales pré-push** : backend `test_bars_c1.py` + `test_places_008.py` + `test_walking_routing.py` **44/44 PASS** ; web `tsc` + `eslint` **0 erreur**, tests unitaires **15/15 PASS**, `build` **20/20** ; Playwright C2 **3/3 PASS**.

## 6. Correctif C3

- Régressions reproduites sur `0d29b83` avant correction : cinq assertions backend échouent sur le cache viewport/provenance déclarée et le budget réinitialisé ; l'E2E `planning.cjs` échoue au retour A → B → A (bouton bloqué, timeout 2 s).
- Cache des recherches et établissements réservé aux coordonnées publiques exactes d'une ville obtenue par le proxy Photon et encore présente dans `CITY_CACHE`. La provenance `city` seule ne suffit pas. GPS, viewport, stop, recherche non contextualisée ou provenance inconnue contournent les caches de lecture et d'écriture. Le GPS et le viewport sont transmis à trois décimales ; les journaux et la purge existants sont conservés.
- Annulation de contexte : chargement, résultats, erreurs et avis sont invalidés ensemble. Les réponses tardives restent protégées par le contexte et la séquence. Le délai réseau affiche un message et libère la recherche.
- Réservation durable atomique dans PostgreSQL avant chaque tentative fournisseur, avec clé `(provider, utc_day)` et compteur seul. Les échecs réseau consomment leur réservation. Aucune redirection HTTP implicite ; une réponse 3xx suit le chemin de secours normal. Les limites RAM de débit et concurrence restent en place. Overpass conserve 800 appels/jour au total, répartis en 700 pour le primaire français et 100 pour le miroir allemand.
- La qualification obligatoire existante exécute les régressions backend, le scénario Chromium de planification et le nouveau scénario PostgreSQL `test_places_daily_budget_is_atomic_durable_and_fails_closed` : concurrence, nouveau processus avec la même base, jour UTC suivant et table indisponible. Aucun service supplémentaire dans le workflow.

### Migration et repli

La migration additive `c3f19e8a7b62` suit `d7b31825ec42` et crée uniquement `places_provider_daily_budgets` (fournisseur, jour UTC, réservations). Lors d'une future livraison autorisée, appliquer `alembic upgrade head` avant d'exposer le backend C3. Une table manquante ou une réservation indisponible interdit l'appel sortant. Le binaire C2 reste compatible avec la table additionnelle ; en cas de repli, conserver la migration appliquée et utiliser l'initContainer de migration compatible (`--keep-migration`), sans downgrade ni suppression des compteurs. Le repli C2 ne fait plus respecter les nouveaux quotas durables : suspendre l'exposition des recherches concernées pendant ce repli. Aucun déploiement effectué dans C3.

Validation locale C3 avant publication : backend SQLite **344 PASS / 26 ignorés** ; test durable sur PostgreSQL local UTF-8 **PASS** (8 réservations simultanées pour un quota de 3, subprocess distinct, changement de jour, panne de table) ; web TypeScript, ESLint ciblé, build 20/20 et tests Node **15/15 PASS** ; qualification Chromium planification avec retour au contexte annulé et changement d’ancrage **PASS**. La CI PR reprend les tests PostgreSQL sur son service 15 dédié.
