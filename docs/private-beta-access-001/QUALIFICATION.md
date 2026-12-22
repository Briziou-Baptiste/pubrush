# PRIVATE-BETA-ACCESS-001 — Bêta privée (option D)

Base de référence `f7cd037` et dossier `private-beta-readiness-001/READINESS_FINAL.md` (38 contrôles physiques historiques acquis). La migration additive `f6b2a9c8d401` conserve les utilisateurs existants actifs, ainsi que leurs identifiants et les relations existantes.

## Mise en œuvre

- `BETA_INVITE_ONLY=true` (ConfigMap proposée pour la bêta) impose un code à `POST /register`. En développement/test le défaut est `false`, en production le défaut est `true`. `GET /register` expose uniquement l’état de la politique avec `Cache-Control: no-store`.
- `/admin/beta-invitations` permet de créer un code individuel de 256 bits, valable de 1 à 720 heures, et de le révoquer. Le code est affiché à la création uniquement. La base conserve son empreinte SHA-256, l'expiration, la consommation et la révocation. L'inscription et la consommation du code sont atomiques. Une suppression de compte ne rend pas le code réutilisable.
- Dans `/admin/users`, l’action « Révoquer l’accès » désactive un compte membre, supprime ses sessions web et tickets associés, invalide ses connexions WebSocket (1008) et purge ses positions en RAM. Les JWT mobiles existants sont refusés à chaque authentification et les connexions futures sont refusées. L'action est définitive pour éviter la réactivation d'anciens JWT. Les administrateurs et invités de barathon disposent de leurs contrôles existants. Un compte révoqué peut être supprimé depuis l’administration existante.
- Les invitations aux barathons, les trois modes d’admission et la récupération des sessions invités restent indépendants. Les fonctions d'administration utilisent l'authentification existante. Les restrictions IP Traefik déjà en place doivent couvrir l'intégralité des préfixes `/admin` et `/api/admin` conformément au dossier de readiness.
- Le formulaire d’inscription web/PWA et l’écran mobile récupèrent la politique du serveur et réagissent aussi au refus 403. Les clients antérieurs restent compatibles avec la connexion des comptes existants.

## Transition vers les inscriptions publiques

Après décision de lancement, configurer `BETA_INVITE_ONLY=false` côté serveur. Les formulaires redeviennent publics à la lecture de la politique. Les comptes existants, les états d’invitation et les révocations restent effectifs. Les codes bêta deviennent superflus pour les nouvelles inscriptions publiques. La migration reste en place pour permettre un retour à la bêta privée et conserver les révocations.

## Qualification

- `backend/tests/test_beta_access.py` couvre la politique, les permissions administratives, la consommation, les expirations, les révocations, la suppression d’un compte, les sessions web et mobile, les WebSockets et les trois modes invités.
- `backend/tests/test_invite_control_postgres.py` réutilise le service PostgreSQL 15 de CI pour les accès concurrents et la migration d’un compte historique.
- `web/tests/qualify-admissions.cjs` exécute les parcours existants avec la bêta active et ajoute la création d'invitation dans l'administration, l'inscription Chromium, la révocation et les contrôles d'accès web/mobile. Le prestataire ORS reste simulé par le harnais.
- Les 38 contrôles physiques historiques restent la référence de non-régression. Aucun appareil physique ni restriction IP réelle de production n'est retesté dans ce lot local/CI.

### Résultats locaux

- Backend, base PostgreSQL 18 jetable sur socket Unix locale et harnais admission dédié : **401 passed, 2 skipped** (scénarios de staging et harnais web-auth PostgreSQL optionnels non configurés).
- Mobile : TypeScript sans erreur, **171 tests Node PASS**.
- Web : TypeScript sans erreur, build Next.js réussi, **53 tests Node PASS**, recette Chromium complète PASS (y compris inscription bêta, PWA, admissions, routage simulé, planification, GPS/chrono, historique et dépenses).
- Invariants de déploiement/rollback : **36 tests PASS**.
- PostgreSQL 15 et exécution avec les dépendances CI : vérification par la CI de la PR.

Ne pas fusionner ni appliquer la configuration ou migration sur la production avant revue indépendante et validation de livraison.
