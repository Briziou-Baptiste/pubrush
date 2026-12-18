# WEB-MAP-001 — Delta Traefik & Conditions fournisseurs

> [!IMPORTANT]
> Ce delta est **préparé localement** pour validation et **non appliqué en production**.

## 1. Delta Traefik (`docs/sec-web-auth-001/traefik-web-recette.yaml`)

Ajout de `Path(\`/api/bars/nearby\`)` à côté de `Path(\`/api/bars/search\`)` sur la règle `pubrush-web-secure` de `pubrush.com` :

```diff
- match: Host(`pubrush.com`) && (Path(`/api/auth/ws-ticket`) || PathPrefix(`/api/admin/`) || Path(`/api/bars/search`) || Path(`/api/barathons`) || PathRegexp(`^/api/barathons/(invitations/lookup|my/(active|upcoming|past)|[0-9]+(/.*)?)$`))
+ match: Host(`pubrush.com`) && (Path(`/api/auth/ws-ticket`) || PathPrefix(`/api/admin/`) || Path(`/api/bars/search`) || Path(`/api/bars/nearby`) || Path(`/api/barathons`) || PathRegexp(`^/api/barathons/(invitations/lookup|my/(active|upcoming|past)|[0-9]+(/.*)?)$`))
```

### Effet
- Conserve `pubrush-web-recette`, `pubrush-web-api-prefix`, `pubrush-compress`, `pubrush-ratelimit`, `pubrush-buffering` et `pubrush-headers`.
- Aucune route d’API privée ou de géolocalisation persistante ajoutée.
- En l’absence de cette route en production, le frontend web bascule proprement sur un message dégradé et maintient `/api/bars/search` pleinement fonctionnel.

## 2. Vérification des fournisseurs gratuits, attributions et limites

| Fournisseur | Usage | Coût | Attribution | Limites / Garde-fous |
|---|---|---|---|---|
| **OpenFreeMap** (`tiles.openfreemap.org/styles/dark`) | Tuiles vectorielles MapLibre | Gratuit (0 €) | `OpenFreeMap © OpenMapTiles · OpenStreetMap` affichée sur la carte | `referrerPolicy: "no-referrer"`, fallback liste si indisponible |
| **Photon (Komoot)** (`photon.komoot.io`) | Autocomplétion ville + fallback backend `/bars/search` | Gratuit (0 €) | OpenStreetMap | Débounce 280 ms, `AbortController`, timeout 5 s, `referrerPolicy: "no-referrer"`, catalogue local de 16 villes françaises en secours |
| **Overpass OSM** (via backend `/bars/nearby`) | Recherche des bars par rayon | Gratuit (0 €) | OpenStreetMap | Déjà encapsulé et mis en cache côté backend (`ExpiringCache` 300 s, deadline 9 s, 1 primaire + 1 secours + Photon fallback) |
| **OSRM / FOSSGIS** (`routing.openstreetmap.de/routed-foot`) | Itinéraires piétons réels | Gratuit (usage démo limité) | `OSRM / FOSSGIS` affiché uniquement si des segments `walking` sont actifs | **Désactivé par défaut en production** (`NEXT_PUBLIC_WALKING_ROUTING_ENABLED !== "true"`). Estimation Haversine à vol d’oiseau clairement libellée sinon. Queue séquentielle 1 100 ms, timeout 5 s, cache 5 min |

## 3. Garantie RGPD & Non-persistance GPS

- **Position GPS personnelle** : demandée uniquement après consentement explicite (`Autoriser pour cette session`), conservée exclusivement en mémoire vive (`useState`), **jamais** persistée dans `localStorage`, `sessionStorage`, cookies ou base de données.
- **Préférence de ville** : seule la ville choisie explicitement par l’utilisateur est mémorisée dans `localStorage` (`pubrush:preferred-city:v1`).
