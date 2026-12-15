# INVITE-CONTROL-001 — Interfaces mobile et web

Le [contrat backend](BACKEND_CONTRACT.md) s’applique au lot. À la création mobile, une sélection explicite envoie le mode choisi. Une création sans sélection utilise le défaut serveur. Les trois modes sont disponibles dans les réglages sur mobile et web. La création complète reste dans le parcours mobile existant.

## Admission et reprise

Le mobile propose la saisie manuelle et le lien profond, pour un compte ou un invité. SecureStore conserve la clé de soumission et l’ID par compte et code. Sur le web, la route applicative `/join/api/admission` conserve la preuve dans un cookie HttpOnly, Secure et SameSite Strict propre au code. Elle prépare la clé dans une réponse séparée avant de soumettre. Le rechargement après une réponse perdue réutilise donc la même clé. Le client et le cookie conservent une tentative au maximum sept jours. La preuve de reprise reste absente des URL et du JavaScript navigateur. Le ticket de socket d’attente est la capacité de courte durée du contrat.

La vue du barathon, le GPS et le salon ne s’ouvrent qu’après la confirmation REST de l’adhésion. Les événements signalent une relecture. La reconnexion, le retour au premier plan et le bouton Actualiser réutilisent cette réconciliation. Le heartbeat WSS ne déclenche aucune lecture périodique. Une réponse liée à un écran quitté est ignorée. La révocation ferme le salon, retire les positions et invalide la copie hors ligne après réception du signal.

Les actions de gestion restent dans Participants sur mobile. Sur le web, le profil ouvre une vue Participants pour les barathons prévus et en cours. Les contrôles de changement de mode, rotation et délégation appartiennent au créateur. Le co-hôte gère la file. Les droits historiques de clôture et les rôles festifs conservent leurs règles propres.

## Qualification isolée

- Les suites ciblées vérifient le cookie, le rejeu de la clé et une confirmation arrivée après un changement de code mobile. Les scénarios historiques du compagnon web continuent de tester le composant de barathon admis et son parcours de compatibilité.
- `web/tests/qualify-admissions.cjs` lance les deux services sur loopback et vérifie par nonce l’identité de l’API et de sa base SQLite jetable avant toute création de compte. Il utilise Chromium, bloque les requêtes vers les autres origines et ferme le navigateur et les deux processus en fin de qualification. Il couvre anciens clients, compte délégué, réponse perdue, rechargement, révocation, rotation, annulation et quatre demandes en attente avec décompte REST/WSS.
- Compilation du web pour ce scénario avec `NEXT_PUBLIC_API_URL=http://localhost:18671`. Le serveur lit `PUBRUSH_ADMISSION_API_URL` en priorité puis l’URL API publique configurée, qui doit être absolue pour le serveur. Le job PR prépare ses propres dépendances et son navigateur jetable.

Le pilote web reste privé. L’authentification publique du salon des membres dépend de `SEC-WEB-AUTH-001`. Les anciens clients web ouvrent leur session avec le mécanisme historique. La première activation du défaut `manual_approval` exige toujours la qualification des clients et du digest de repli.


## Continuité de la couverture backend

| Référence | Cas collectés | Suite locale sans PostgreSQL |
|---|---:|---|
| `8b139d9` | 308 | 292 réussis, 16 ignorés |
| PR #15 backend `cd7010c` et lot interfaces | 323 | 300 réussis, 23 ignorés |

Les 15 nouveaux cas du lot backend comprennent huit cas HTTP/WSS et sept cas PostgreSQL exécutés par le job dédié. Le test de tête Alembic a été renommé pour suivre la nouvelle migration. Le lot interfaces ne modifie aucun fichier backend.
