# WEB-RECIPE-001 — Recette web

Base exacte : `3de192e0b135243420d7952e877ad53e6511b4ed`. Clone de travail isolé ; aucune modification de `fix/chrono-stable`, aucun merge, VPS ni EAS.

## Périmètre

- Navigation : logo vers `/`, accueil vers `/app`, origine contextuelle limitée aux routes internes connues ; cibles tactiles et menu public compact.
- Carte de planification : centrage volontaire sur la position locale au niveau 16 ; carte active et chronomètre inchangés.
- Suggestions : 3 caractères, debounce 400 ms, espacement minimum 2 s par composant, 3 résultats maximum ; annulation et garde de contexte existantes ; recherche manuelle conservée.
- Budget : uniquement Photon pour les suggestions, même si Google est configuré pour la recherche explicite. Sous-budget de 400 réservations/jour UTC, 3/10 s, 1 simultanée, inclus dans les 2 000 réservations Photon/jour et 10/10 s préexistantes. La réservation est durable dans la table existante ; aucune nouvelle migration ; refus 429 sans appel supplémentaire. Cache uniquement pour origines publiques vérifiées ; précision GPS existante minimale à 3 décimales, aucun stockage de position personnelle. Aucun appel ORS nécessaire pour les suggestions.
- Admissions membre : contrat REST et socket `/ws/me` existants ; le proxy Next existant transmet le cookie membre et CSRF, jamais le JWT. Reprise via cookie HttpOnly limité à la route d’admission, ID de demande non-capacité contrôlé par le backend. Pour une invitation restrictive, seul le mode est visible avant approbation ; pour un code libre, nom, date et organisateur. Le parcours invité reste distinct et nécessite un consentement explicite avant remplacement de la session.
- Notifications : file d’admission existante, compteur accessible, réconciliation REST sur reconnexion ; notifications de liste aux participants restants lors d’ajout/retrait. Pas de socket GPS supplémentaire.
- Partage : message convivial, données autorisées disponibles, natif et copie de texte en repli. La ville n'étant pas portée par le modèle du barathon, elle est omise plutôt qu'inférée depuis des coordonnées ; les champs disponibles sont facultatifs. Les deux implémentations du format sont maintenues dans les packages respectifs afin de préserver les contextes de build.

## Qualification locale

- Backend obligatoire : 380 PASS, 12 skipped après redirection du cache Python dans /tmp et mise à jour de la liste des tables de lieux publics autorisées par le test RGPD (nouvelle table déjà introduite par WEB-ROUTING-001, pas de changement de schéma).
- Tests ciblés backend après ajout des cas recette : 30 PASS.
- Mobile TypeScript : PASS ; déclaration de l'import CSS existant pour TypeScript 6. Tests Node : 171 PASS.
- Web TypeScript local : PASS au HEAD publié ; build Next : PASS en CI. Suite Node complète locale : 49 PASS, 1 échec d'environnement (deux instances React issues des dépendances réutilisées dans deux worktrees, test historique chrono).
- Chromium local : démarrage impossible dans la sandbox ; scénarios ajoutés au harnais isolé CI existant. Pas de prétention à une recette visuelle locale réussie. Le workflow archive les captures 320/390/1280 produites si la recette complète réussit.
- Avant : captures de WEB-MAP-001/WEB-ROUTING-001 conservées dans les dossiers de preuves historiques ; elles ne constituent pas une nouvelle campagne avant/après exhaustive.

La recette indépendante reste subordonnée à une CI verte et à la vérification des captures nouvelles. Aucun fournisseur ORS réel appelé.

## CI initiale 50491386106

- Backend applicatif : 367 PASS, 27 skipped ; PostgreSQL séparé PASS ; mobile PASS ; aucun EAS.
- Chromium : routage simulé, nouveau scénario admissions membre (reprise, approbation, identité inchangée), planification avec suggestions clavier et pilotage actif PASS ; arrêt pendant la navigation membre (clic expiré).
- C1 : nom accessible explicite du logo et assertion de sa véritable destination, précision du diagnostic de test ; ajustement exact du test d’invariant CI au chemin des captures synthétiques, sans élargir les actions ni les permissions.
- Preuve avant : artefact `pubrush-active-captures` du run 50486853218 (HEAD 65ba2a8, arbre strictement identique à 3de192e), captures actif desktop et mobile.

## CI C1 50491823807 et ajustement C2

- Backend applicatif + invariants de déploiement, PostgreSQL, mobile et détection de livraison : PASS ; EAS skipped. Chromium a confirmé le parcours membre, la reprise, la file live, la planification et le pilotage actif. Timeout identifié précisément sur le nouveau lien de retour : symbole flèche inclus dans le nom accessible attendu. C2 masque cette décoration aux technologies d’assistance.
- C2 : le recentrage de géolocalisation est également câblé sur la carte de modification planifiée (position locale effacée à la fermeture de la recherche), et non uniquement à la création. Test backend ciblé supplémentaire : notification WSS après retrait à un participant non gestionnaire, PASS. Vérification TypeScript web : PASS.
