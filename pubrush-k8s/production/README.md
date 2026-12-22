# Configuration de production

- Le manifest par défaut [`../pubrush-config.yaml`](../pubrush-config.yaml) conserve `OPENROUTESERVICE_ENABLED: "false"`.
- Ce manifest [`pubrush-config.yaml`](pubrush-config.yaml) versionne l'état réel de production (`OPENROUTESERVICE_ENABLED: "true"`) pour éviter toute désactivation accidentelle.
- Les deux ConfigMaps versionnent aussi `BETA_INVITE_ONLY: "true"` pendant la bêta privée.
- [`../backend-deployment.yaml`](../backend-deployment.yaml) consomme :
  - `BETA_INVITE_ONLY` via `configMapKeyRef: pubrush-config`
  - `OPENROUTESERVICE_ENABLED` via `configMapKeyRef: pubrush-config`
  - `OPENROUTESERVICE_API_KEY` via `secretKeyRef: pubrush-secrets` (jamais versionnée).

## Règle impérative

- **Ne jamais commiter la clé `OPENROUTESERVICE_API_KEY`.**
- **Ne jamais appliquer globalement `kubectl apply -f pubrush-k8s/` ni `kubectl apply -f pubrush-k8s/pubrush-config.yaml` en production** : cela écraserait le ConfigMap `pubrush-config` et désactiverait silencieusement ORS (`"false"`).

## Procédure de déploiement en production

1. Avant livraison de PRIVATE-BETA-ACCESS-001, vérifier les préconditions de sauvegarde, de migration et de confinement administratif dans [le dossier de qualification](../../docs/private-beta-access-001/QUALIFICATION.md#préconditions-de-livraison).
2. Appliquer uniquement le ConfigMap de production :
   ```bash
   kubectl apply -f pubrush-k8s/production/pubrush-config.yaml
   ```
3. Redémarrer le déploiement backend pour prendre en compte les variables d'environnement (les `configMapKeyRef` ne sont relues qu'au démarrage des pods) :
   ```bash
   kubectl rollout restart deployment/pubrush-backend
   kubectl rollout status deployment/pubrush-backend
   ```

## Vérification post-déploiement (sans appel ORS)

1. Vérifier le ConfigMap :
   ```bash
   kubectl get configmap pubrush-config -o jsonpath='{.data.OPENROUTESERVICE_ENABLED}'
   # Attendu : true
   kubectl get configmap pubrush-config -o jsonpath='{.data.BETA_INVITE_ONLY}'
   # Attendu : true
   ```
2. Vérifier la variable effectivement chargée dans le pod backend :
   ```bash
   kubectl exec deploy/pubrush-backend -- printenv OPENROUTESERVICE_ENABLED
   # Attendu : true
   kubectl exec deploy/pubrush-backend -- printenv BETA_INVITE_ONLY
   # Attendu : true
   ```
3. Vérifier la présence (non vide) de la clé dans le Secret sans l'afficher :
   ```bash
   kubectl get secret pubrush-secrets -o jsonpath='{.data.OPENROUTESERVICE_API_KEY}' | wc -c
   # Attendu : valeur > 0
   ```
