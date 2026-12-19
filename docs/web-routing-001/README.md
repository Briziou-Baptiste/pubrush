# WEB-ROUTING-001 (C1) — Routage piéton mutualisé, provenance publique & finitions cartographiques

## 1. Évaluation officielle openrouteservice (ORS / HeiGIT)

| Critère | Constat vérifié (sources officielles HeiGIT / ORS) |
|---|---|
| **URL officielle actuelle** | `https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson` |
| **Limites publiques Directions V2** | Maximum **50 waypoints** (aligné sur la limite de 50 étapes PubRush), **6 000 km** max par itinéraire piéton. |
| **Quotas plan Standard** | **2 000 req / jour** et **40 req / minute** (plafond dur HTTP 429/403). |
| **Facturation / usage commercial** | Le plan public gratuit n'entraîne pas de facturation automatique. Toutefois, les mentions légales HeiGIT encadrent l'usage commercial / support sans accord préalable (`enquiry@openrouteservice.org`). **Par prudence, `OPENROUTESERVICE_ENABLED` reste `"false"` par défaut dans Kubernetes** jusqu'à confirmation explicite des conditions commerciales et fourniture sécurisée de la clé. |
| **Licence & attribution** | Données dérivées OpenStreetMap / CC-BY-SA 4.0 & ODbL. Attribution web et mobile : `© openrouteservice by HeiGIT \| Data from OpenStreetMap` (affichée uniquement lorsque des segments piétons réels sont présentés). |
| **Confidentialité (P0)** | `POST /bars/route` exige la **provenance publique vérifiée côté serveur** (`PUBLIC_VENUE_REGISTRY` alimenté uniquement par `/bars/search` et `/bars/nearby`, ou résolution serveur `barathon_id`/`stop_ids` filtrée sur `stop_type in {"bar", "food"}` et vérifiée dans le registre). Les coordonnées privées, GPS, `meeting_point`, arbitraires ou déclarées par le client ne sont **jamais** transmises à ORS ni lues/écrites dans `ROUTE_SEGMENT_CACHE`. |
| **Budget interne PubRush** | `ProviderBudget("openrouteservice")` : `max_concurrent=2`, `30 req / 60 s`, `1 800 req / jour` UTC (compteurs PostgreSQL durables `places_provider_daily_budgets`, jamais décrémentés lors des replis), timeout `6 s`, `max_attempts=1`. |
| **Tolérance de snapping** | **150 m** max entre un établissement demandé et les extrémités du tracé retourné (les centroïdes OSM d'établissements ou grandes places peuvent se situer à ~100–150 m du chemin piéton routable). Toute géométrie incohérente, inversée ou métrique aberrante est rejetée et jamais mise en cache. |

---

## 2. Configuration Kubernetes (préparée, non appliquée)

- [`pubrush-k8s/pubrush-config.yaml`](../../pubrush-k8s/pubrush-config.yaml) : `OPENROUTESERVICE_ENABLED: "false"` (désactivé par défaut).
- [`pubrush-k8s/pubrush-secrets.template.yaml`](../../pubrush-k8s/pubrush-secrets.template.yaml) : placeholder `OPENROUTESERVICE_API_KEY: "CHANGE_ME_OPTIONAL_ORS_API_KEY"` (aucun secret versionné).
- [`pubrush-k8s/backend-deployment.yaml`](../../pubrush-k8s/backend-deployment.yaml) : injection via `configMapKeyRef` et `secretKeyRef` (`optional: true`) sur l'ancre `&backend-env`.
- **Renouvellement de processus obligatoire** : les variables d'environnement Kubernetes (`ConfigMap` / `Secret`) ne sont lues qu'au démarrage du conteneur. Toute modification de `OPENROUTESERVICE_ENABLED` ou `OPENROUTESERVICE_API_KEY` nécessite un redémarrage contrôlé du pod :
  ```bash
  kubectl rollout restart deployment/pubrush-backend -n default
  ```
- **Cache lorsque ORS est désactivé** : dès que `OPENROUTESERVICE_ENABLED=false` (ou clé absente), `compute_pedestrian_route` n'interroge **plus** `ROUTE_SEGMENT_CACHE` et retourne immédiatement un repli Haversine explicite (`reason="disabled"` ou `"not_configured"`).

---

## 3. Delta Traefik préparé (non appliqué en production)

Dans `docs/sec-web-auth-001/traefik-web-recette.yaml` (règle `pubrush-web-secure`) :

```diff
- match: Host(`pubrush.com`) && (... || Path(`/api/bars/nearby`) || Path(`/api/barathons`) || ...)
+ match: Host(`pubrush.com`) && (... || Path(`/api/bars/nearby`) || Path(`/api/bars/route`) || Path(`/api/barathons`) || ...)
```

Conserve `observability.accessLogs: false`, `tracing: false`, rate-limiting et middlewares existants.

---

## 4. Distinction qualification simulée vs réelle

- **Qualification actuelle (C1)** : toutes les réponses ORS sont **simulées** (tests unitaires/CI Python + Node, aucun appel réseau réel vers HeiGIT, aucun compte fournisseur créé).
- **Qualification réelle authentifiée** : **reportée** après validation formelle des conditions commerciales HeiGIT et injection sécurisée de `OPENROUTESERVICE_API_KEY` en environnement privé.
- **Prérequis production** : migration Alembic `c3f19e8a7b62` appliquée + delta Traefik + `OPENROUTESERVICE_ENABLED="true"` uniquement après validation.
