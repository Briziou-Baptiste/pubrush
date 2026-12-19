# WEB-ROUTING-001 C2 — Routage piéton mutualisé

## Conditions officielles et activation

Conditions HeiGIT vérifiées le 19 décembre 2026 dans les [CGU](https://account.heigit.org/info/tos), [plans](https://account.heigit.org/info/plans), [FAQ](https://account.heigit.org/info/faq-and-contact) et [déclaration de transparence](https://account.heigit.org/info/transparency-statement).

- Le plan Standard coûte **0 €**, permet l'usage commercial dans ses limites et ne requiert aucun accord commercial préalable identifié dans les conditions en vigueur. HeiGIT ne propose ni plan payant ni SLA. Les dépassements donnent lieu à un refus ou à une suspension de l'accès, sans bascule payante.
- Directions V2 `foot-walking` accepte jusqu'à 50 points de passage et 6 000 km. Quotas de 2 000 appels par période fournisseur de 24 h à compter du premier appel et de 40 par fenêtre glissante de 60 s. URL officielle `https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson`.
- Les CGU interdisent la transmission de données personnelles et HeiGIT ne fournit pas de DPA. Selon sa déclaration de transparence volontaire, HeiGIT conserve l'IP, la clé et la requête/réponse complète pendant sept jours. Certaines métadonnées et les coordonnées ORS arrondies à deux décimales sont conservées sans limite de durée. Le routage PubRush ne transmet que les coordonnées d'établissements publics prouvés côté serveur et utilise l'IP du serveur.
- Résultats ORS sous CC BY-SA 4.0, données OSM sous ODbL. La réutilisation des résultats est encouragée sous réserve des conditions HTTP et de la licence. Attribution ORS et OpenStreetMap sur le web et les cartes mobiles, y compris le parcours actif.
- `OPENROUTESERVICE_ENABLED=false` par défaut, y compris lorsque la variable est absente. Activation après validation utilisateur et qualification authentifiée réelle uniquement. Le présent lot n'a créé aucun compte et n'a effectué aucun appel ORS réel.

## Provenance publique durable et parcours historiques

La migration additive `d8f42a19c7e3` suit `c3f19e8a7b62`. Elle crée `places_public_venues` et `places_provider_rolling_budgets`, sans modifier les barathons existants ni les compteurs des autres fournisseurs.

Le registre RAM C1 de deux heures est remplacé par des preuves durables constituées des identifiants OSM (node/way/relation et ID), des coordonnées normalisées à six décimales comme `BarathonStop` et de la catégorie source `amenity`. Seuls pub, bar, biergarten, taphouse, nightclub, restaurant, cafe, fast_food et food_court sont admissibles. Les preuves proviennent des métadonnées Photon et Overpass, jamais de `stop_type` déduit, d'un nom, d'une position personnelle ou d'une assertion du client. L'origine de recherche n'est pas stockée. Une reclassification observée par une recherche invalide la preuve de cette identité source. Les résultats Google seuls restent en estimation en l'absence de preuve OSM, pour éviter de conserver durablement des coordonnées issues de Google.

Un barathon créé ou consulté ultérieurement peut retrouver la preuve durable à partir de ses coordonnées persistées. Pour les étapes historiques inconnues, le repli est Haversine. La revalidation s'effectue à la demande via la recherche publique existante, bornée par les budgets Photon/Overpass, puis par rapprochement exact des coordonnées normalisées ou remplacement explicite de l'étape avec le résultat public. Aucune recherche automatique ne transmet les noms ou coordonnées historiques non vérifiés. Les identifiants serveur des étapes et l'appartenance au barathon sont contrôlés, y compris pour les invités admis. Une étape `meeting_point` reste exclue même si elle coïncide avec un établissement connu. Les origines non prouvées ne sont pas lues dans le cache ORS et ne l'alimentent pas.

Les réponses client requérant des références serveur sont associées aux coordonnées attendues, avec HTTP 409 si le parcours a changé. Les requêtes en vol possèdent une clé incluant les coordonnées effectives, l'ordre et les références serveur. Une annulation individuelle ne coupe pas un autre demandeur. Les clés des segments et les gardes de publication protègent aussi les cartes mobiles.

## Quotas, configuration et repli

Le budget ORS conserve les limites de concurrence locales acquises (2 appels simultanés), un délai fournisseur de 6 s, une réservation PostgreSQL durable avant chaque appel, et une limite interne de **1 800 appels sur les dernières 24 h et 30 sur les dernières 60 s**. Les réservations sont sérialisées par verrou de ligne PostgreSQL et utilisent son horloge après acquisition. Elles ne sont jamais remboursées après un échec. La disparition du stockage provoque un repli sans réseau. Les HTTP 403 et 429 arrêtent immédiatement les appels du parcours et déclenchent un blocage durable (24 h et 60 s respectivement, augmenté selon `Retry-After` si applicable). La récupération binaire pour les chaînes invalides reste limitée à quatre appels supplémentaires et au délai global de 25 s.

La tolérance de snapping demeure 150 m pour les grands établissements et les places. Les contrôles de géométrie et les fallbacks de C1 sont maintenus.

- [`pubrush-k8s/pubrush-config.yaml`](../../pubrush-k8s/pubrush-config.yaml) maintient `OPENROUTESERVICE_ENABLED: "false"`.
- [`pubrush-k8s/pubrush-secrets.template.yaml`](../../pubrush-k8s/pubrush-secrets.template.yaml) contient uniquement un placeholder de clé. Le déploiement backend transmet la variable via le Secret.
- Appliquer la migration `d8f42a19c7e3` avant toute exposition du nouveau backend. Le delta Traefik C1 pour `Path(\`/api/bars/route\`)` reste nécessaire. Les middlewares et la désactivation des access logs sont conservés.
- Désactivation via ConfigMap ou retrait de clé, suivie d'un renouvellement contrôlé du processus. Le backend ignore immédiatement son cache ORS dès le démarrage désactivé. Les caches clients gardent au plus cinq minutes un résultat réel et les écrans actifs purgent les résultats expirés chaque minute, ainsi qu'à la reprise de visibilité/avant-plan. La durée résiduelle en premier plan est donc au plus six minutes à partir de la dernière réponse réelle reçue. Le POST partagé possède un délai de 30 s. Un repli Haversine ne s'inscrit pas dans le cache réel. En cas de retour à C1, conserver les tables et compteurs et laisser ORS désactivé.

## Qualification

Reproductions indépendantes au HEAD C1 `ac74554ce083bfed50a37e4f733e34603e3ceb03`, avant correction :

| Sonde | C1 | C2, test obligatoire |
|---|---|---|
| Photon résidentiel sans filtre | Deux entrées registre, un appel ORS et un segment caché | `test_residential_photon_without_filter_never_establishes_public_provenance` |
| Consultation différée et registre vide | `unverified_waypoints` après purge/redémarrage | `test_historical_barathon_requires_public_revalidation_and_survives_cache_expiry`, `test_ors_rolling_quota_and_public_proof_survive_midnight_restart_and_concurrency` |
| Remplacement même ID, latitude 43.61 → 43.65 | Un seul appel, ancienne latitude publiée comme walking | `same persisted stop IDs with changed coordinates never coalesce or republish stale geometry` sur web et mobile |
| Quotas fournisseur | Jour UTC et récupération binaire possible sur 403 | Tests PostgreSQL fenêtre 24 h, passage minuit, refus après concurrence et processus distinct, et `test_ors_throttling_stops_chain_recovery_and_next_request` |
| Attribution carte mobile active | Absente | Test `mobile screens use mutualized fetchBackendWalkingRoutes and drop direct OSRM calls` |
| CSRF web réel | Correctif C1 confirmé indépendamment, couvert seulement en tests séparés CI | `qualifyRouting` dans `web/tests/qualify-admissions.cjs`, vraie session, 403 sans CSRF, POST réel 200, réponse ORS simulée |

Les suites standard CI exécutent les tests backend, PostgreSQL, TypeScript, mobile, web et le scénario Chromium. Les routes et la session sont réelles dans le scénario isolé. Seul ORS est simulé pour le calcul de parcours. La qualification authentifiée ORS réelle, notamment le snapping, demeure une étape avant activation.

## C3 — Qualification réelle ORS

Le [code source officiel ORS](https://github.com/GIScience/openrouteservice/blob/main/ors-engine/src/main/java/org/heigit/ors/routing/RouteResultBuilder.java) réinitialise les segments si les instructions sont désactivées. C3 demande donc `instructions: true` pour obtenir les métriques par segment. Le parseur conserve uniquement les coordonnées et métriques utiles à PubRush. La régression échoue sur C2 (`walking_count=0`) et passe sur C3. Les 21 tests locaux de routage passent.

Qualification locale avec PostgreSQL, vraie session web et véritable API HeiGIT, établissements publics OSM revérifiés : Le Bibent (`osm:node:5981188951`), Le Florida (`osm:node:1666191502`), Le Wallace (`osm:node:313982682`). Un appel POST Directions `foot-walking` GeoJSON, HTTP 200, 37 sommets et indices `[0,8,36]`. Métriques fournisseur : 100,2 m / 72,2 s et 562 m / 404,6 s. Snapping mesuré de 3,27 à 10,54 m (limite 150 m). PubRush affiche 662 m et 8 min, deux segments walking, avec attribution ORS. Réutilisation du cache par l'API et repli Haversine après désactivation, sans appel supplémentaire. Une réservation durable constatée. En-têtes de quota : limite 2 000, restant 1 996, reset 1797768558. Budget global de qualification épuisé (5/5, incluant la tentative manuelle utilisateur), aucun retry. Aucun appel ORS supplémentaire autorisé. ORS reste désactivé par défaut jusqu'à la validation utilisateur.
