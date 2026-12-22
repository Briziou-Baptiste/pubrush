# Configuration ORS de production

- Le manifest par défaut [`../pubrush-config.yaml`](../pubrush-config.yaml) conserve `OPENROUTESERVICE_ENABLED: "false"`.
- Ce manifest [`pubrush-config.yaml`](pubrush-config.yaml) versionne l'état réel de production (`OPENROUTESERVICE_ENABLED: "true"`) pour éviter toute désactivation accidentelle lors d'un ré-apply.
- [`../backend-deployment.yaml`](../backend-deployment.yaml) consomme :
  - `OPENROUTESERVICE_ENABLED` via `configMapKeyRef: pubrush-config`
  - `OPENROUTESERVICE_API_KEY` via `secretKeyRef: pubrush-secrets` (jamais versionnée).
- Ne jamais commiter la clé réelle ni réappliquer `../pubrush-config.yaml` directement en production.
