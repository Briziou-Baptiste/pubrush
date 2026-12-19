# WEB-ROUTING-001 — Routage piéton mutualisé & finitions cartographiques

## 1. Admissibilité openrouteservice (ORS / HeiGIT)

| Critère | Constat vérifié |
|---|---|
| **Gratuité / Facturation** | Plan **Standard** public à **0 €**, sans carte bancaire ni facturation automatique. Dépassement bloqué par HTTP 429/403. |
| **Usage commercial** | Autorisé sur le plan Standard public sous réserve du respect des quotas, CGU et attribution. |
| **Quotas Directions V2 (`foot-walking`)** | **2 000 requêtes / jour** et **40 requêtes / minute** (plafond dur fournisseur). |
| **Budget interne PubRush (`ProviderBudget`)** | Conservateur : `max_concurrent=2`, `30 req / 60 s`, **`1 800 req / jour` UTC** (compteurs PostgreSQL durables via `places_provider_daily_budgets`), timeout `6 s`, `max_attempts=1`. |
| **Confidentialité** | Seules les coordonnées **publiques des bars** sont transmises (jamais de GPS utilisateur, nom, email ou ID utilisateur). Clé API exclusivement côté serveur. |
| **Attribution** | Affichée dans `PlanningMap.tsx` dès qu'un segment réel est actif : `© openrouteservice by HeiGIT \| Data from OpenStreetMap` (CC-BY-SA 4.0 / ODbL). |
| **Point d'attention utilisateur** | Nécessite la création manuelle d'un compte gratuit sur `account.heigit.org` pour obtenir `OPENROUTESERVICE_API_KEY`. **Aucune souscription ni clé n'a été créée automatiquement.** |

---

## 2. Delta Traefik préparé (non appliqué en production)

Dans `docs/sec-web-auth-001/traefik-web-recette.yaml` (règle `pubrush-web-secure`) :

```diff
- match: Host(`pubrush.com`) && (... || Path(`/api/bars/nearby`) || Path(`/api/barathons`) || ...)
+ match: Host(`pubrush.com`) && (... || Path(`/api/bars/nearby`) || Path(`/api/bars/route`) || Path(`/api/barathons`) || ...)
```

Conserve `observability.accessLogs: false`, `tracing: false`, rate-limiting et middlewares existants.

---

## 3. Procédure de déploiement & garanties de repli

### Prérequis
1. **Migration Alembic `c3f19e8a7b62`** appliquée sur PostgreSQL (crée `places_provider_daily_budgets` utilisé par `ProviderBudget` pour `"openrouteservice"`).
2. **Delta Traefik** appliqué pour exposer `POST /api/bars/route` vers le backend FastAPI.
3. **Secret K8s (optionnel pour activer le routage réel)** :
   - `OPENROUTESERVICE_API_KEY` : clé gratuite issue de `account.heigit.org` (jamais exposée côté client).
   - `OPENROUTESERVICE_ENABLED` : `"true"` par défaut dès qu'une clé est présente ; `"false"` coupe immédiatement les appels externes.

### Garanties de repli
- Si `OPENROUTESERVICE_API_KEY` est absent, `OPENROUTESERVICE_ENABLED=false`, le quota journalier/minute est épuisé, ou le fournisseur renvoie une erreur :
  - `POST /bars/route` retourne HTTP `200` avec `provider="haversine"`, `status="straight_line"`, distances et durées estimées (4,8 km/h).
  - Si certains segments sont déjà en cache et un nouveau segment échoue/épuise le quota : mode **`mixed`** (conserve les segments réels en cache + repli Haversine uniquement sur le segment manquant).
  - Si ORS renvoie HTTP `404` (aucun itinéraire piéton) : `status="unavailable"` distinct du repli Haversine.
  - Les segments réels sont mis en cache par paire de coordonnées publiques (`ROUTE_SEGMENT_CACHE`, TTL 30 min, purgé activement par `places_cache_purge_watcher`). Les fallbacks Haversine ne sont pas mis en cache afin de permettre une reprise automatique ultérieure.

### Rollback
- Désactivation immédiate sans redéploiement de code : définir `OPENROUTESERVICE_ENABLED=false` (ou retirer `OPENROUTESERVICE_API_KEY`). L'application bascule instantanément sur Haversine sans erreur.
