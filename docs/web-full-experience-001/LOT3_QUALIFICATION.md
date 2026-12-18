# WEB-FULL-EXPERIENCE-001 — Lot 3

Base : main post-fusion PR #19 `e87fd46cd32431516e08f44134e36a7c6a3c3d07`.

## Périmètre et garanties

- Démarrage depuis la fiche planifiée, avec attribution optionnelle des rôles festifs via les contrats mobiles existants. L’état serveur est relu en cas de résultat incertain.
- `/app/active/[id]` réutilise la vue invitée, le ticket WSS, les réconciliations REST, le chronomètre versionné, la carte et la géolocalisation éphémère. Le canal utilisateur existant réconcilie les admissions et changements de délégation. Aucune persistance GPS, aucun nouveau service.
- Les commandes utilisent les API existantes : créateur pour le départ; créateur ou Maître du trajet/Capitaine pour modification et clôture; co-hôte également pour chrono et transition; arrêt et clôture soumis à la même autorisation serveur (`check_is_maitre_du_trajet`, exception administrateur conservée, invités exclus), indépendamment de la délégation co-hôte. Aucun élargissement des permissions backend. La validation d’étape transmet impérativement `expected_stop_id`. La clôture est proposée après validation de toutes les étapes; l’arrêt reste distinct. Aucune mutation automatique en cas de résultat incertain.
- Gestion des participants, admissions et invitations via la page existante. Le navigateur restaure la session par cookie et aucune donnée GPS n’est stockée localement.
- Le manifeste privé existant couvre déjà `/app/active/*`, les API numériques du barathon, les tickets et les canaux WSS `me` et `barathons`. Delta déclaratif : commentaires de couverture uniquement, pas de règle supplémentaire ni d’ouverture publique. Aucun changement de production, migration ou EAS. Le correctif C1 aligne le client mobile sur les permissions serveur.

## Limites navigateur

La géolocalisation est volontaire et nécessite HTTPS et l’autorisation du navigateur. Les onglets en arrière-plan, les écrans verrouillés et les appareils hors connexion peuvent suspendre les watches et WebSockets. L’interface applique la suspension/reprise et les délais GPS conservateurs existants sans promettre de suivi continu. Une position fraîche est requise à la reprise. La liste du parcours reste disponible sans carte/GPS, et les commandes se suspendent pendant la reconnexion. La qualification physique Safari/Chrome Android est hors lot 3.

## Preuves

- Backend : test ciblé cookie + bearer sur démarrage, CSRF, chrono, conflit étape, délégation/rétrogradation et clôture : PASS.
- Web : TypeScript et build Next.js ; 29 tests invités/admissions/chrono/carte de non-régression : PASS local.
- Recette Chromium intégrée au harnais isolé `web/tests/qualify-admissions.cjs` : `web/tests/active.cjs` (desktop 1280, smartphone 390, état partagé cookie/bearer, conflit versions, remplacement, permissions, rechargement et clôture). Le lancement local de Chrome échoue dans cette session. La CI [50313254978](https://github.com/Briziou-Baptiste/pubrush/actions/runs/50313254978) du HEAD `63c7e86` a validé Chromium, et les [deux captures](https://github.com/Briziou-Baptiste/pubrush/actions/runs/50313254978/artifacts/17234971144) ont été téléchargées et inspectées. Backend 322 PASS, 25 skipped; PostgreSQL 15 et TypeScript mobile PASS. Seule anomalie CI : l'ancien garde des actions autorisées rejetait `upload-artifact`. Exception strictement confinée au job web PR, aux deux PNG synthétiques, sans permission additionnelle. Test de garde ciblé PASS local. Le scénario est enrichi d'un opt-in GPS synthétique et d'un ajout d’étape pour la qualification finale.

Pour lancer uniquement le nouveau scénario, dans l’environnement de recette déjà qualifié :

```sh
npm run build --prefix web
PUBRUSH_ACTIVE_ONLY=1 PUBRUSH_SHOTS=/tmp/pubrush-active-shots \
  PUBRUSH_PLAYWRIGHT_MODULE=/chemin/playwright PUBRUSH_TEST_PYTHON=python \
  node web/tests/qualify-admissions.cjs
```


## Correctif C1 — B1

- Les trois lectures authentifiées exposent `can_end`, calculé par la même règle que les deux commandes terminales. Champ absent ou non vrai : commandes masquées. Le serveur revérifie sous verrou avant toute mutation. La sortie individuelle ne termine pas le barathon.
- Le mobile transmet éventuellement `complete_stop_id` à la commande terminale, sans effectuer de validation préalable séparée. L'étape et la transition terminale sont validées dans la même transaction ; les appels historiques sans paramètre restent compatibles.
- Le chrono web est suspendu pendant la reconnexion/réconciliation, y compris si la connexion est perdue pendant la vérification de session.
- Tests ciblés locaux : matrice cookie/bearer (arrêt et clôture, membre, co-hôte, rétrogradation, invité même Capitaine, état/admission inchangés, transaction autorisée), 3 PASS ; mobile bugfix-018, 35 PASS ; chrono web, 1 PASS ; TypeScript web et mobile PASS.
- Aucun changement des manifestes, migrations, configuration VPS, navigation d'authentification ni Metro 8082. La recette physique reste hors périmètre C1.
