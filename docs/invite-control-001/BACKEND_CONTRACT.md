# INVITE-CONTROL-001 — Contrat backend

Ce contrat sert aux interfaces mobile et web du lot suivant. Tous les chemins REST ci-dessous sont relatifs à la racine de l’API.

## Cycle d’admission

| Mode | Code ou QR | Ajout direct du créateur | Demandes existantes |
|---|---|---|---|
| `open_code` | Adhésion immédiate | Autorisé | Restent en attente après passage depuis `manual_approval` |
| `manual_approval` | Demande en attente | Autorisé. Accepte aussi la demande active du compte ajouté | Le créateur et les co-hôtes décident |
| `closed` | Invitation introuvable | Refusé, y compris à la création | Annulées lors de la fermeture |

Une adhésion existante continue dans les trois modes. Seuls les barathons `planned` et `started` admettent de nouveaux membres. La rotation et les transitions terminales annulent les demandes en attente. Un refus ou une annulation termine cette demande. Une nouvelle clé soumet une nouvelle demande avec un code encore utilisable. La révocation retire l’adhésion et invalide toute reprise de la demande d’origine. Un code toujours ouvert autorise une nouvelle tentative explicite. La rotation ou la fermeture retire l’accès par le code partagé.

`barathon_join_requests` conserve les tentatives indépendamment des adhésions. Une demande dure au maximum 24 h. Les décisions sont conservées sept jours à compter du traitement ou de l’expiration, avec purge par lots du watcher existant. Les retries restent idempotents pendant cette fenêtre. Les demandeurs authentifiés ont au plus une demande en attente par barathon. Une file contient au plus 30 demandes en attente. Aucun compte invité ni accès aux données du barathon avant l’approbation.

## REST

| Méthode et route | Autorisation et données |
|---|---|
| `POST /barathons/invitations/lookup` | Public, corps `{join_code}`. Réponse `{mode}` ou `404 INVITATION_UNAVAILABLE` pour code inconnu, fermé, remplacé ou terminal. |
| `POST /barathons/admissions` | Corps `{join_code, username?}` et en-tête `X-Admission-Key`. Un compte non invité utilise son Bearer et omet `username`. Un invité anonyme transmet un pseudo de 2 à 30 caractères et omet le Bearer. |
| `GET /barathons/admissions/{id}` | Compte demandeur avec son Bearer ou anonyme avec la clé d’origine. Renvoie l’état de la demande. |
| `POST /barathons/admissions/{id}/cancel` | Même authentification. Annule une demande en attente. Une répétition retourne `cancelled`. Une demande déjà acceptée ou refusée répond `409 ADMISSION_DECIDED`. |
| `POST /barathons/admissions/{id}/session` | Clé d’origine de l’invité anonyme. Retourne `{access_token, token_type}` après approbation et vérification de l’adhésion. `409 ADMISSION_NOT_APPROVED` pendant l’attente et après révocation. |
| `POST /barathons/admissions/{id}/ws-ticket` | Clé d’origine de l’invité anonyme. Pendant l’attente, retourne `{ticket, expires_in: 30}`. |
| `GET /barathons/{barathon_id}/admissions` | Créateur ou co-hôte admis. Liste de `{id, username, created_at, expires_at}` triée par ancienneté, limitée à 30 entrées. |
| `POST /barathons/{barathon_id}/admissions/{id}/decision` | Créateur ou co-hôte admis. Corps `{decision: "approve" | "reject"}`. Répéter une décision identique retourne le résultat courant. Une décision opposée, expirée, annulée ou révoquée répond `409 ADMISSION_DECIDED`. |
| `GET /barathons/{barathon_id}/invitation` | Créateur. Retourne `{mode, revision, join_code}`. |
| `PATCH /barathons/{barathon_id}/invitation` | Créateur. Corps `{mode, revision}`. Retourne les réglages courants. Une modification effective incrémente la révision. |
| `POST /barathons/{barathon_id}/invitation/rotate-code` | Créateur. Corps `{revision}`. Incrémente la révision et retourne le nouveau code. Un retry d’une rotation déjà effectuée répond `409 INVITATION_REVISION_CONFLICT`. Relire les réglages. |
| `PATCH /barathons/{barathon_id}/participants/{user_id}/role` | Créateur. Corps et réponse comportent `role: "co_host" | "participant"`. La réponse contient aussi `user_id`. La promotion vise un membre non invité. La rétrogradation conserve l’adhésion. |
| `DELETE /barathons/{barathon_id}/participants/{user_id}` | Garde historique créateur/administrateur. Retire l’adhésion et les rôles, purge l’accès Photo Mystère et les positions en RAM. Pour un membre déjà absent, retourne les détails actuels. |

Générer `X-Admission-Key` avec **32 octets aléatoires encodés en base64url sans padding**, soit 43 caractères. Réutiliser la clé exacte en cas de timeout ou de réponse perdue. Pour un anonyme, elle sert aussi de preuve de reprise. La garder dans le stockage de session adapté au client, jamais dans l’URL. Un `id` seul ne donne aucun droit. Hors approbation, la réponse d’état contient seulement `id`, `status` et `expires_at`. Une approbation ajoute `barathon_id`. Un compte déjà admis peut recevoir un état approuvé sans ID de demande.

La soumission retourne `202 pending`, `201 approved` pour une entrée immédiate ou `200` pour un résultat déjà établi. Un compte qui soumet une autre clé alors qu’une demande reste en attente reçoit `409 ADMISSION_ALREADY_PENDING` et l’état de la demande existante. Réconcilier avec cet ID. `429 ADMISSION_QUEUE_FULL` indique une file pleine. Le limiteur IP et compte distingue les limites temporelles et indique alors `Retry-After`.

À la création, `POST /barathons` accepte `invitation_mode`. Un client ancien qui omet le champ conserve `open_code` pendant la phase de compatibilité. Les vues de détail et actives gagnent `invitation_mode` et `invitation_revision`. Les listes ajoutent `membership_role` et conservent les valeurs historiques de `current_user_role`. Les anciennes routes `/barathons/by-code/{code}` et `/barathons/join-guest` conservent le format de succès en `open_code`. En mode manuel, elles renvoient `409 APPROVAL_REQUIRED` sans créer de demande. En mode fermé, elles renvoient le même `404` qu’un code inconnu.

La délégation donne accès à la file, aux décisions, au réglage du chrono et à `/next-step`. Elle ne change ni les gardes historiques de `/stop` et `/finish`, ni les permissions festives. Le client qui pilote une étape doit envoyer `expected_stop_id` pour éviter qu’un retry n’avance l’étape suivante.

## WSS et réconciliation

| Canal | Message | Client |
|---|---|---|
| `/ws/me` | `BARATHON_ADMISSIONS_CHANGED` avec `barathon_id` | Créateur et co-hôtes. Relire les droits et la file. Une rétrogradation utilise le même signal. |
| `/ws/me` | `ADMISSION_STATUS_CHANGED` avec `request_id` | Demandeur authentifié. Relire l’état. |
| `/ws/admissions/{id}?ticket=…` | `ADMISSION_STATUS_CHANGED` avec `request_id`, puis fermeture normale | Invité anonyme. Relire l’état. Utiliser un nouveau ticket si la connexion tombe alors que la demande reste en attente. Le ticket sert uniquement à ce canal WSS. |
| `/ws/me` | `BARATHON_ACCESS_CHANGED` et `BARATHON_LIST_REFRESH` | Membre révoqué. Invalider les vues de ce barathon et réconcilier. |
| `/ws/barathons/{id}` | Événements historiques d’adhésion et `FRIEND_LOCATION_EXPIRED`. Fermeture `1008` pour l’exclu. | Membres admis. Le GPS et son snapshot exigent `started`. |

Le canal d’attente permet uniquement le heartbeat `PING` avec un `ping_id` textuel de 64 caractères au plus. Les événements signalent une relecture. Déclencher REST à l’ouverture du socket, sur reconnexion, au retour au premier plan et après un signal. Une lecture par vue à la fois, puis relancer si un signal est arrivé pendant la lecture. Les anciens événements restent disponibles. Les clients doivent accepter qu’une surcharge ferme un socket avec `1013` et impose une réconciliation. Aucun polling périodique ni push dans ce lot.

Le pilote web reste privé. L’ouverture publique dépend de `SEC-WEB-AUTH-001` pour le cookie HttpOnly et l’authentification WSS web des membres. Le ticket dédié à la salle d’attente n’ouvre aucun autre canal.

## Migration et repli

La migration additive `f2d18a7c9b31` part de `d5a4a8f4e671`. Le défaut SQL initial et les lignes historiques sont `open_code`. L’API accepte explicitement les trois stratégies. L’activation du défaut API par `PUBRUSH_MANUAL_APPROVAL_DEFAULT=true` est une étape séparée, après qualification des clients et du digest de repli. La bascule du défaut SQL peut se faire alors par une migration distincte. Un retour arrière du défaut ne réouvre aucun barathon déjà restrictif.

Avant le **premier mode restrictif utilisé en production**, qu’il soit explicite ou issu du défaut, inscrire comme cible de repli un digest immuable déjà qualifié sur ces contrats. Après ce point, utiliser uniquement ce digest ou un autre digest qualifié qui applique la même politique, avec `rollback-backend.sh --keep-migration`. Un ancien binaire qui ignore les modes peut admettre un invité via l’ancienne route. Ne pas le réintroduire. Ne pas faire de downgrade Alembic. La procédure de livraison doit vérifier cette cible avant activation.

## Qualification

Le workflow `Invite Control PostgreSQL 15` utilise une base jetable, accessible seulement sur le réseau du job, avec un schéma isolé par test. Il couvre la migration depuis le chronomètre, le rejeu concurrent et les arbitrages entre approbation, refus, annulation et fermeture. La suite HTTP/WSS couvre aussi la non-exposition des données avant approbation, la reprise invitée, la révocation, la délégation, la durée de conservation et les anciens chemins.
