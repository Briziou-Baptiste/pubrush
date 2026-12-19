# WEB-MAP-001 — Delta Traefik, Budgets Fournisseurs & Confidentialité

> [!IMPORTANT]
> Ce delta est **préparé localement** pour validation et **non appliqué en production**.

## 1. Delta Traefik minimal (`docs/sec-web-auth-001/traefik-web-recette.yaml`)

Ajout de `Path(\`/api/bars/cities\`)` et `Path(\`/api/bars/nearby\`)` à côté de `Path(\`/api/bars/search\`)` sur la règle `pubrush-web-secure` de `pubrush.com` :

```diff
- match: Host(`pubrush.com`) && (Path(`/api/auth/ws-ticket`) || PathPrefix(`/api/admin/`) || Path(`/api/bars/search`) || Path(`/api/barathons`) || PathRegexp(`^/api/barathons/(invitations/lookup|my/(active|upcoming|past)|[0-9]+(/.*)?)$`))
+ match: Host(`pubrush.com`) && (Path(`/api/auth/ws-ticket`) || PathPrefix(`/api/admin/`) || Path(`/api/bars/cities`) || Path(`/api/bars/search`) || Path(`/api/bars/nearby`) || Path(`/api/barathons`) || PathRegexp(`^/api/barathons/(invitations/lookup|my/(active|upcoming|past)|[0-9]+(/.*)?)$`))
```

- Conserve `pubrush-web-recette`, `pubrush-web-api-prefix`, `pubrush-compress`, `pubrush-ratelimit`, `pubrush-buffering` et `pubrush-headers`.
- Maintient `observability.accessLogs: false` et `tracing: false`.
- Centralise toute l’autocomplétion Photon derrière le backend authentifié (`/api/bars/cities`).

## 2. Budgets conservateurs par fournisseur (`backend/app/api/routes/bars.py`)

Limites appliquées **sur chaque appel externe effectif** (et non uniquement sur la requête entrante), dimensionnées pour des services publics gratuits OSM et un VPS partagé :

| Fournisseur | Usage | Concurrence | Débit | Budget / jour (UTC) | Timeout | Tentatives max | Justification |
|---|---|---|---|---|---|---|---|
| **Photon** (`photon.komoot.io`) | `/bars/cities`, `/bars/search`, fallback `/bars/nearby` | `2` | `10 / 10 s` | `2 000` | `4 s` | `1` | Instance communautaire sans SLA ; débounce + `CITY_CACHE` (600 s) absorbent l’essentiel du trafic |
| **Overpass** (`openstreetmap.fr` / `overpass-api.de`) | `/bars/nearby` | `2` | `4 / 10 s` | `800` | `5,5 s` / `2,5 s` | `2` (1 primaire + 1 secours) | Requêtes spatiales plus lourdes ; cache `NEARBY_CACHE` (300 s) pour origines non-GPS |
| **OSRM / FOSSGIS** (`routing.openstreetmap.de/routed-foot`) | Routage piéton (désactivé par défaut en prod) | `1` | `1 / 1,1 s` | `300` | `5 s` | `1` | Instance de démonstration ; repli Haversine explicite si désactivé ou épuisé |
| **Google Places** (optionnel, clé requise) | Non utilisé en prod gratuite | `2` | `10 / 10 s` | `1 000` | `5 s` | `1` | Garde-fou budgétaire si activé ultérieurement |
| **OpenFreeMap** (`tiles.openfreemap.org/styles/dark`) | Tuiles vectorielles client | — | — | Gratuit | `8 s` | — | `referrerPolicy: "no-referrer"`, attribution sombre, fallback liste |

Lorsque le budget d’un fournisseur est atteint :
- `/bars/cities` et `/bars/search` retournent HTTP `429` ; le frontend bascule sur le catalogue local de 16 villes françaises (autocomplétion) ou affiche un avis explicite.
- `/bars/nearby` tente le secours Photon si son budget est disponible ; sinon retourne `X-Places-Reason: provider_rate_limited` / `daily_budget_exhausted` avec liste vide et message dégradé.

## 3. Confidentialité GPS : garanties PubRush vs rétention externe

### Garanties maîtrisées par PubRush
- **Aucune persistance GPS personnelle** : ni base de données, ni `localStorage`, ni `sessionStorage`, ni cookies. Seule la ville choisie explicitement est mémorisée (`pubrush:preferred-city:v1`).
- **Minimisation** : les coordonnées issues de la géolocalisation personnelle sont arrondies à **3 décimales (~110 m)** avant transmission.
- **Aucun cache serveur GPS / provenance incertaine** : `coord_source=gps` ou absent/`unknown` n’est jamais lu ni écrit dans `SEARCH_CACHE` ou `NEARBY_CACHE`.
- **Purge TTL active** : `places_cache_purge_watcher` dans `backend/app/core/lifespan.py` (toutes les 60 s) évince les entrées expirées des autres caches (`city`, `viewport`, `stop`, `CITY_CACHE`) sans attendre de lecture ni de saturation.
- **Journaux** : `accessLogs: false` sur Traefik ; `SensitiveDataFilter` redacte `lat`, `lon`, `lng`, `latitude`, `longitude` dans les logs Uvicorn et applicatifs.

### Rétention hors contrôle de PubRush
- Les requêtes envoyées aux fournisseurs externes gratuits (**Photon / Komoot**, **Overpass**, **OpenFreeMap**, et **OSRM / FOSSGIS** si activé) sont soumises aux politiques de confidentialité et de journalisation réseau propres à ces opérateurs tiers.

## 4. Candidat futur pour le routage piéton : openrouteservice (hors périmètre C2)

- **Statut dans C2** : **non intégré**, aucune inscription, aucune clé API et aucune facturation.
- **Critères d’évaluation ultérieurs** : quotas gratuits vs auto-hébergement Docker (RAM/CPU sur VPS partagé), attribution obligatoire OpenStreetMap / openrouteservice, repli Haversine explicite.

## 5. Complément C3

Les budgets quotidiens sont des réservations atomiques PostgreSQL, commises avant l'appel et conservées lors d'un redémarrage. La clé contient uniquement le fournisseur et le jour UTC ; le compteur est un entier. Si la réservation échoue, l'appel est refusé. Overpass partage le limiteur RAM C2 mais utilise deux budgets durables distincts : primaire français 700/jour (sous la limite indicative de 1 000/jour par projet) et miroir allemand 100/jour (objectif prudent pour un usage régulier, d'après les conditions déjà examinées). Les réponses 3xx ne sont pas suivies automatiquement. Les autres plafonds restent ceux de C2.

Le cache des recherches et bars proches est réservé aux villes publiques dont les coordonnées à quatre décimales correspondent exactement à une réponse de ville du proxy encore en cache. Les origines GPS, viewport, stop, non vérifiées et inconnues ne lisent ni n'écrivent ces caches, y compris si elles coïncident avec une recherche publique précédente. GPS et viewport sont transmis à trois décimales. Les autres garanties et limites de rétention externe de C2 continuent de s'appliquer.
