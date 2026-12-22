# PRIVATE-BETA-ACCESS-001 — Bêta privée (option D)

Base historique de la recette `f7cd037`, branche C1 synchronisée sur `cd132a2` (PR ORS #28 intégrée) et dossier `private-beta-readiness-001/READINESS_FINAL.md` (38 contrôles physiques historiques acquis). La migration additive `f6b2a9c8d401` conserve les utilisateurs existants actifs, ainsi que leurs identifiants et les relations existantes.

## Mise en œuvre

- `BETA_INVITE_ONLY=true` (ConfigMaps par défaut et de production) impose un code à `POST /register`. En développement/test le défaut est `false`, en production le défaut est `true`. `GET /register` expose uniquement l’état de la politique avec `Cache-Control: no-store`. Toute valeur autre que `true` ou `false` (après normalisation des espaces et de la casse) ferme les inscriptions et renvoie HTTP 503 `BETA_CONFIGURATION_INVALID`.
- `/admin/beta-invitations` permet de créer un code individuel de 256 bits, valable de 1 à 720 heures, et de le révoquer. Le code est affiché à la création uniquement. La base conserve son empreinte SHA-256, l'expiration, la consommation et la révocation. L'inscription et la consommation du code sont atomiques. Une suppression de compte ne rend pas le code réutilisable. La révocation d’un code consommé renvoie 409. La révocation de l’accès du compte se fait depuis `/admin/users`. Les dates de l’API incluent explicitement UTC.
- Dans `/admin/users`, l’action « Révoquer l’accès » désactive un compte membre, supprime ses sessions web et tickets associés, invalide ses connexions WebSocket (1008) et purge ses positions en RAM en diffusant immédiatement `FRIEND_LOCATION_EXPIRED` aux participants restants. La réinitialisation de mot de passe est bloquée pour ce compte, avec la même réponse qu’un compte inconnu. Les JWT mobiles existants sont refusés à chaque authentification et les connexions futures sont refusées. L'action est définitive pour éviter la réactivation d'anciens JWT. Les administrateurs et invités de barathon disposent de leurs contrôles existants. Un compte révoqué peut être supprimé depuis l’administration existante.
- Les invitations aux barathons, les trois modes d’admission et la récupération des sessions invités restent indépendants. Les fonctions d'administration utilisent l'authentification existante. Les restrictions IP Traefik déjà en place doivent couvrir l'intégralité des préfixes `/admin` et `/api/admin` conformément au dossier de readiness.
- Le formulaire d’inscription web/PWA et l’écran mobile récupèrent la politique du serveur et réagissent aussi au refus 403. Les clients antérieurs restent compatibles avec la connexion des comptes existants.

## Transition vers les inscriptions publiques

Après décision de lancement, configurer `BETA_INVITE_ONLY=false` côté serveur. Les formulaires redeviennent publics à la lecture de la politique. Les comptes existants, les états d’invitation et les révocations restent effectifs. Les codes bêta deviennent superflus pour les nouvelles inscriptions publiques. La migration reste en place pour permettre un retour à la bêta privée et conserver les révocations.

## Qualification

- `backend/tests/test_beta_access.py` couvre la politique, les permissions administratives, la consommation, les expirations, les révocations, la suppression d’un compte, les sessions web et mobile, les WebSockets et les trois modes invités.
- `backend/tests/test_invite_control_postgres.py` réutilise le service PostgreSQL 15 de CI pour les accès concurrents et la migration d’un compte historique.
- `web/tests/qualify-admissions.cjs` exécute les parcours existants avec la bêta active et ajoute la création d'invitation dans l'administration, l'inscription Chromium, la révocation et les contrôles d'accès web/mobile. Le prestataire ORS reste simulé par le harnais.
- Les 38 contrôles physiques historiques restent la référence de non-régression. Aucun appareil physique ni restriction IP réelle de production n'est retesté dans ce lot local/CI.

### Résultats locaux initiaux (HEAD `239ab19`)

- Backend, base PostgreSQL 18 jetable sur socket Unix locale et harnais admission dédié : **401 passed, 2 skipped** (scénarios de staging et harnais web-auth PostgreSQL optionnels non configurés).
- Mobile : TypeScript sans erreur, **171 tests Node PASS**.
- Web : TypeScript sans erreur, build Next.js réussi, **53 tests Node PASS**, recette Chromium complète PASS (y compris inscription bêta, PWA, admissions, routage simulé, planification, GPS/chrono, historique et dépenses).
- Invariants de déploiement/rollback : **36 tests PASS**.
- PostgreSQL 15 et exécution avec les dépendances CI : vérification par la CI de la PR.

Ne pas fusionner ni appliquer la configuration ou migration sur la production avant revue indépendante et validation de livraison.

## Préconditions de livraison

À exécuter uniquement après verdict de la revue indépendante et validation humaine de livraison.

1. Confirmer le SHA approuvé, la CI, les images backend et web immuables par digest, et la pause de livraison EAS pendant toute l’intervention backend-first. Conserver les références des images et de la configuration actuellement actives pour le repli.
2. Vérifier la révision Alembic active attendue `d8f42a19c7e3`. Effectuer une sauvegarde PostgreSQL fraîche chiffrée hors VPS, vérifier son intégrité et tester sa restauration isolée sur PostgreSQL 15. Confirmer les comptes/participants et l'état de la configuration avant migration. La restauration reste distincte d'un rollback applicatif et nécessite une validation humaine.
3. Appliquer uniquement le ConfigMap de production versionné (`BETA_INVITE_ONLY=true`, `OPENROUTESERVICE_ENABLED=true`), en conservant les Secrets en place. Ne pas appliquer globalement le répertoire Kubernetes ni le ConfigMap par défaut en production. La nouvelle politique doit rester privée pendant livraison et repli. Conserver le backend monopod (`Recreate`, 1/1) pour les sessions temps réel en RAM.
4. Utiliser la procédure backend-first : appliquer la migration additive `f6b2a9c8d401` sur la cible vérifiée, confirmer la révision et les contraintes (FK `beta_invitations.user_id` SET NULL, cascades sessions/tickets), puis démarrer le backend nouveau par digest. Vérifier la santé, la politique effective `GET /register`, le refus sans code, le maintien des comptes actifs et la révocation. Livrer le web compatible après le backend. Vérifier la valeur ORS effective sans appeler le fournisseur.
5. Confirmer le confinement administratif avant toute ouverture réseau membre : `/admin`, `/admin/*` et `/api/admin/*` (y compris les nouveaux chemins) exigent la restriction IP existante et l'authentification applicative. Réaliser les contrôles autorisé/refusé depuis des origines adaptées, y compris les routes directes de l'API et les chemins WebSocket. La permission de modifier Traefik est distincte de cette livraison. Maintenir le confinement existant tant que ce contrôle n'est pas acquis. Après livraison, effectuer la recette physique propriétaire sur les appareils appropriés; les 38 résultats historiques ne constituent pas une recette du nouveau SHA.
6. En cas d'échec, arrêter la livraison et conserver le confinement réseau. Privilégier le rollback applicatif backend par digest avec `--keep-migration`, sans downgrade Alembic : les données d'invitation et de révocation doivent être préservées. L'ancien backend ignore toutefois `BETA_INVITE_ONLY` et `is_active`. Un retour à cet ancien backend exige donc de maintenir les routes membres/inscription confinées ou de suspendre l'accès jusqu'au rétablissement du contrôle bêta; ne pas autoriser des inscriptions publiques ni réactiver les comptes révoqués pendant le repli. Réappliquer le candidat corrigé après vérification. La restauration de la sauvegarde est réservée à un incident de données validé par le propriétaire.

### Correctif C1 — qualification ciblée

La CI PostgreSQL 15 exécute explicitement les tests de bêta et de contraintes Alembic avec `WEB_AUTH_REQUIRE_PG15=1` sur le schéma jetable du harnais existant. Les tests incluent la révocation des quatre connexions WebSocket (web et mobile, personnelle et barathon), l'expiration GPS observée, la suppression d'un compte, les cascades des sessions et tickets et les invitations consommées conservées. Les contrôles mobiles couvrent le formulaire privé et le 403 de bascule. Chromium vérifie la fermeture active 1008 et la transition vers le mode public sur l'environnement isolé, puis rétablit le mode privé avant les scénarios historiques.

Résultats locaux du correctif C1 avant CI : 54 tests backend ciblés réussis et 2 skips PostgreSQL attendus sur SQLite, 15 tests ciblés réussis sur PostgreSQL 18 jetable, 17 tests du harnais mobile de navigation/inscription, 5 tests de date web, 5 invariants ConfigMap (dont les 3 invariants ORS existants), et harnais Chromium complet réussi. La preuve PostgreSQL 15 vient des logs détaillés du job CI dédié.
