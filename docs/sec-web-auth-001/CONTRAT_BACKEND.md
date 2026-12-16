# SEC-WEB-AUTH-001 — Contrat backend pour le frontend

## Routage et transport

Le frontend utilise la même origine HTTPS pour les pages, les appels REST et les WebSockets. Dans les exemples, `/api` est le préfixe du proxy sur `https://pubrush.com`. Le proxy retire ce préfixe avant de transmettre au backend et relaie les upgrades WebSocket. Il transmet `Origin`, `Cookie`, `X-CSRF-Token` et `Sec-WebSocket-Protocol` sans les journaliser, et restitue `Set-Cookie` et `Cache-Control` sans mise en cache. Ce routage fait partie du lot frontend. Il utilise le proxy existant.

- `WEB_AUTH_ORIGIN` vaut `https://pubrush.com` par défaut. Pour une recette isolée, configurer l’origine HTTPS exacte, sans chemin ni barre oblique finale.
- `NATIVE_WS_ORIGIN` vaut `https://api.pubrush.com` par défaut. React Native peut envoyer l’origine dérivée de son URL WSS. Configurer l’origine native exacte si l’hôte de l’API change. Les deux origines doivent être distinctes.
- Le cookie `__Host-pubrush_session` est opaque, limité à l’hôte, avec `Path=/`, `HttpOnly`, `Secure`, `SameSite=Strict` et une expiration absolue de 24 h. Utiliser `credentials: "same-origin"` sur les appels web. Les réponses d’authentification web et les réponses REST avec cookie sont `Cache-Control: no-store`.

## Session et CSRF

Les chemins ci-dessous sont ceux du backend. Le frontend ajoute `/api` selon le routage ci-dessus.

| Route | Requête | Succès |
| --- | --- | --- |
| `POST /auth/login` | JSON `{ "email": "...", "password": "..." }` et `Origin` | `200`, cookie et `{ user, csrf_token, expires_at }` |
| `GET /auth/session` | Cookie | `200`, même objet. Utiliser cette route au chargement ou après un rechargement de page. |
| `POST /auth/logout` | Cookie, `Origin`, `X-CSRF-Token` | `204`, révocation de la session et expiration du cookie |
| `DELETE /me` | Cookie, `Origin`, `X-CSRF-Token` | `200`, suppression de compte, révocation des sessions et expiration du cookie |
| `POST /auth/ws-ticket` | Cookie, `Origin`, `X-CSRF-Token` et JSON `{ "scope": "me" }` ou `{ "scope": "barathon", "barathon_id": 42 }` | `200`, `{ "ticket": "...", "expires_in": 30 }` |

`user` expose `id`, `email`, `username`, `is_admin` et `is_guest`. `expires_at` est une date UTC. Garder `csrf_token` en mémoire et l’envoyer dans `X-CSRF-Token` pour chaque mutation authentifiée par cookie. Le navigateur fournit `Origin` automatiquement. Après un changement de session, récupérer le jeton associé par `GET /auth/session`. Les endpoints existants qui attendent un membre acceptent le cookie et appliquent leurs règles métier actuelles.

- `401` indique l’absence d’une session valide, son expiration ou sa révocation. Arrêter la reprise WSS et repasser par la connexion ou la reprise d’une admission approuvée.
- `403` indique un refus d’origine, de CSRF ou d’autorisation métier. Consulter `detail` et, pour les admissions, `X-Error-Code`.
- `422` indique une requête invalide. `429` indique une limite de débit. Respecter `Retry-After`.
- Utiliser exclusivement le cookie dans les appels web authentifiés. Une requête avec cookie **et** `Authorization` reçoit `401`. Retirer les anciens JWT de `localStorage` lors de la bascule.

## WebSockets

Demander un nouveau ticket avant chaque tentative, y compris après un échec réseau. Le serveur consomme le ticket atomiquement. Le ticket est lié à une session valide et à un seul canal. Pour un salon, le backend vérifie aussi l’appartenance au barathon et son état à l’émission puis à la connexion.

```ts
const scope = barathonId === undefined
  ? { scope: "me" }
  : { scope: "barathon", barathon_id: barathonId };
const response = await fetch("/api/auth/ws-ticket", {
  method: "POST",
  credentials: "same-origin",
  headers: { "Content-Type": "application/json", "X-CSRF-Token": csrfToken },
  body: JSON.stringify(scope),
});
if (!response.ok) throw new Error(`Ticket WSS refusé (${response.status})`);
const { ticket } = await response.json();
const channel = barathonId === undefined ? "me" : `barathons/${barathonId}`;
const socket = new WebSocket(`wss://${window.location.host}/api/ws/${channel}`, [
  "pubrush.v1",
  `ticket.${ticket}`,
]);
```

Le serveur sélectionne uniquement `pubrush.v1`. Le navigateur joint le cookie au handshake WSS. L’URL du socket authentifié contient seulement le chemin et, selon le canal, l’identifiant du barathon. Une ouverture refusée peut apparaître comme un échec de handshake côté navigateur. Un socket ouvert est fermé avec `1008` lors de l’expiration de la session ou d’une révocation. Après fermeture, relire la session et l’état REST pertinent avant de reprendre. Le TTL de 30 secondes s’applique à l’ouverture du socket. Les messages et les contrôles GPS du salon suivent le contrat existant.

La déconnexion ferme immédiatement les sockets de cette session sur le processus qui la traite. Les autres processus recontrôlent les sessions actives en lot toutes les 5 secondes. Le changement ou la réinitialisation du mot de passe révoque toutes les sessions web du compte, puis ce même contrôle ferme leurs sockets. La suppression du compte et le retrait d’un participant conservent leurs fermetures métier immédiates. Les sessions web d’invité sont en plus liées à la ligne de participation, dont la suppression invalide le cookie et les tickets associés.

## Invitations et compatibilité

- **Membre connecté.** Les endpoints d’admission et de gestion des participants acceptent la session web. La soumission, l’annulation, les décisions et la délégation restent soumises aux règles d’INVITE-CONTROL-001 et au contrôle CSRF.
- **Invité en attente.** Le proxy Next existant `/join/api/admission` garde la clé d’admission dans son cookie HttpOnly et appelle le backend avec `X-Admission-Key`. Le contrat `POST /barathons/admissions/{id}/ws-ticket` puis `/ws/admissions/{id}?ticket=…` reste compatible avec les clients existants. Le ticket opaque expire après 30 secondes et ne sert qu’une fois. Demander un ticket neuf à chaque ouverture et masquer la query string de cette route dans les journaux du proxy. Le canal informe de la décision, sans authentifier un participant.
- **Invité approuvé.** Ajouter au proxy Next une action qui appelle `POST /barathons/admissions/{id}/web-session`. Le proxy vérifie l’origine comme pour les actions existantes et transmet l’`Origin` vérifié, uniquement le cookie de session web s’il existe, et `X-Admission-Key` lu depuis le cookie d’admission. Relayer le `Set-Cookie` tel quel et renvoyer `{ user, csrf_token, expires_at }`. La reprise requiert toujours une demande approuvée et une participation valide. La clé d’admission reste côté serveur.
- **Mobile et clients historiques.** `POST /login`, le Bearer REST, `POST /barathons/join-guest` en mode historique autorisé et `POST /barathons/admissions/{id}/session` gardent leur réponse JWT. Les routes WSS historiques acceptent `?token=…` avec l’origine native exacte ou sans en-tête `Origin`, selon le client natif. L’origine web est refusée pour ce mode. Les JWT mobiles continuent d’expirer selon leur contrat actuel.
- **Photo Mystère.** La réclamation et le jeton de capacité d’upload sur la page publique restent autonomes. Ce jeton a sa portée propre. Les actions membre utilisent le cookie et le CSRF.

## Surfaces publiques et administration

| Surface | Règle |
| --- | --- |
| Vitrine, pages légales, `/delete-account` | Pages publiques. L’intégration web passe par `/auth/login` puis `DELETE /me` avec CSRF. Le parcours de suppression déjà livré continue de fonctionner avec le contrat historique jusqu’à sa migration. |
| `/join/{code}`, `/participants` et nouveau routage web `/api` | Conserver le confinement de la recette privée à l’entrée. Le code d’invitation désigne un parcours, et le backend applique le mode d’admission et les permissions de participation à chaque action. |
| `/admin` côté site | Garder le confinement de la recette pour l’interface et sa page de connexion. Migrer l’interface sur le cookie et vérifier `user.is_admin` avant d’afficher les données. |
| `/admin/*` côté API | Vérification du rôle actuel en base sur chaque route. `401` sans session, `403` pour un membre sans rôle admin. Les mutations web exigent le CSRF. Le backend ne sert aucune page `/admin`. |
| `/docs`, `/docs/oauth2-redirect`, `/redoc`, `/openapi.json` | Routes désactivées côté API, retour `404`. |
| `/health`, inscription, récupération de mot de passe, invitation et capture photo | Contrats publics existants et contrôles propres à chaque endpoint. |

## Migration et retour arrière

La révision additive `d7b31825ec42` suit `f2d18a7c9b31`. PostgreSQL stocke les empreintes des secrets, les liens d’autorisation et les dates d’expiration dans `web_sessions` et `ws_tickets`. Le backend purge les entrées expirées en lots. Les migrations précédentes et les données de barathons, chronomètres et invitations restent compatibles. Le temps réel et le GPS gardent leur infrastructure actuelle.

En cas de retour arrière, refermer le routage du nouveau frontend, remettre l’ancien binaire applicatif avec l’initContainer de migration compatible avec la révision déjà appliquée, et conserver la base sur `d7b31825ec42`. Utiliser le mécanisme de rollback existant avec `--keep-migration`. Après une période sous l’ancien binaire, invalider les sessions web résiduelles avant de réactiver le frontend sécurisé. Cette invalidation concerne uniquement `web_sessions` et cascade aux tickets liés. Un mot de passe peut avoir changé avec l’ancien code pendant cette période.

Le backend fournit le contrat de mise en œuvre. La recette HTTPS/WSS sur le proxy de qualification et la migration du frontend sont nécessaires avant toute ouverture du site applicatif.
