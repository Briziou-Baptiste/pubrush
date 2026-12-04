# PubRush — WEB-PILOT-001 (Rapport d'implémentation — Lot 1)

**Date :** 4 décembre 2026  
**Branche :** `feature/web-pilot-001` (créée depuis `origin/main` au commit qualifié `4d2c62cf995d1f8a01951b15782c442cb9cc7484`)  
**Verdict :** `READY_FOR_DEVICE_TEST` *(validation automatisée et recette locale HTTPS/WSS isolée passées ; recette physique iPhone Safari + Chrome Android + Gate 0 Expo Go non encore exécutée — ne pas fusionner ni déployer avant exécution physique et validation propriétaire)*

---

## 1. Résumé de l'implémentation (Lot 1 — Participant web dans un barathon mixte)

L'implémentation étend progressivement Next.js (`web/`) sur le backend FastAPI et PostgreSQL existants, sans Redis, sans migration SQL, sans modification de l'application mobile ni du mécanisme EAS Update (`@pubrush-tester/mobile`), et sans aucune mutation Kubernetes ou PostgreSQL de production.

### Capacités livrées
- **Accès par lien ou par code + pseudo :** nouvelle page d'entrée `/join` (saisie normalisée du code d'invitation) redirigeant vers `/join/[code]`, aperçu public réel (`GET /barathons/by-code/{code}`), adhésion invité (`POST /barathons/join-guest`), gestion explicite des statuts `404` (code inconnu), `409` (`GUEST_USERNAME_TAKEN`), `400` (barathon déjà terminé), et conservation isolée de l'identité invitée par code au rechargement (`pubrush_guest_${code}` nettoyé de tout champ non identitaire).
- **Temps réel résilient (`BarathonWsClient`) :**
  - Garde singleton stricte (génération incrémentée + détachement/fermeture systématique avant toute nouvelle ouverture -> **zéro socket concurrente**).
  - Heartbeat `PING` toutes les `15 s` avec timeout `PONG` à `10 s` pour détecter rapidement les sockets muettes en 4G/NAT ou sortie de veille mobile.
  - Backoff exponentiel borné avec jitter ±25 % (`1 s -> 15 s`), réinitialisé à l'ouverture.
  - Reprise automatique au premier plan et retour réseau (`visibilitychange`, `pageshow`, `online`, `offline`) avec sonde `PING` immédiate sur socket prétendument ouverte.
  - Réconciliation REST systématique (`GET /barathons/{id}` + `GET /barathons/{id}/my-role`) protégée par `AbortController` et compteur monotone anti-réponses obsolètes.
  - Traitement exact des rejets pré-acceptation (`CloseEvent.code = 1006` -> contrôle REST `401`/`403`/`404` ou statut terminal `completed`/`stopped`/`failed`) ainsi que `1000` et `1008` : **arrêt définitif** de la reconnexion et du polling sans boucle infinie.
- **Événements métier & fraîcheur :** gestion complète de `BARATHON_STARTED`, `BARATHON_NEXT_STEP`, `BARATHON_STOP_COMPLETED`, `BARATHON_STOP_REPLACED`, `BARATHON_STOP_ADDED`, `BARATHON_PARTICIPANT_JOINED`, `FRIEND_LOCATION_UPDATE`, `FRIENDS_LOCATIONS_SNAPSHOT` (**remplacement complet**, jamais de fusion ; purge immédiate à chaque `onopen`), `FRIEND_LOCATION_EXPIRED`, `BARATHON_STOPPED` et `BARATHON_FINISHED`. Nettoyage défensif côté client des positions > `65 s` en complément du watcher backend (`60 s`).
- **GPS opt-in bidirectionnel (`useGuestGeolocation`) :** désactivé par défaut ; actif uniquement si `optIn === true` ET `status === "started"` ET `document.visibilityState === "visible"` ET `navigator.onLine !== false` ET non terminal/révoqué. Throttling aligné mobile (`>= 8 s` ou déplacement `>= 10 m`), arrêt immédiat (`clearWatch`) à l'arrière-plan, hors-ligne, révocation ou clôture, refus GPS non bloquant (parcours + itinéraires piétons externes toujours utilisables), **zéro persistance** de coordonnées GPS dans `localStorage`, `sessionStorage`, cookies, caches ou logs.
- **Carte interactive Leaflet client-only (`GuestBarathonMap`) + fallback liste :** import dynamique `ssr: false` (zéro erreur SSR), étapes numérotées, tracé d'ordre du parcours, marqueurs amis éphémères (mobile vs invité web) avec fraîcheur relative, position locale en RAM, tuiles sombres avec secours automatique OSM et bascule immédiate en vue liste si indisponible.
- **Sécurité & pression réseau Traefik :**
  - En-têtes `Referrer-Policy: no-referrer` et `Cache-Control: no-store, no-cache, must-revalidate, proxy-revalidate` sur `/join` et `/join/:path*` (en préservant `/photo-capture`).
  - Aucun log de JWT ou d'URL authentifiée ; aucun token dans les URLs de navigation.
  - Polling REST de secours espacé à `35 s` uniquement quand la WebSocket est saine, désactivé hors connexion et sur état terminal/révoqué.
- **Diffusion backend de révocation (optionnel Lot 1 validé) :** lors d'un `DELETE /barathons/{id}/participants/{user_id}`, en plus de `clear_user_location` et `close(1008)`, le backend diffuse `FRIEND_LOCATION_EXPIRED` aux participants restants afin que le marqueur du participant exclu disparaisse immédiatement sur mobile et web.

---

## 2. Vérification des 12 critères d'acceptation (`WEB-QUALIFICATION-001` §10)

| # | Critère | Statut | Preuve |
|---|---|---|---|
| 1 | Invitation, aperçu réel, persistance identité au reload, erreurs `404`/`409`/`400` | **PASS (auto)** | `web/tests/join-page.test.cjs` + `backend/tests/test_barathon_guest_invitation.py` + `test_web_pilot_mixed.py` |
| 2 | Temps réel complet (`STARTED`, `NEXT_STEP`, `STOP_REPLACED`, `STOP_ADDED`, `PARTICIPANT_JOINED`, `FRIEND_LOCATION_*`, `STOPPED`/`FINISHED`) | **PASS (auto)** | `web/tests/join-page.test.cjs` + recette locale HTTPS/WSS |
| 3 | Reconnexion auto résiliente (singleton, backoff jitter `1 s -> 15 s`, heartbeat `15 s / 10 s`, `visibilitychange`/`online`, `AbortController`) | **PASS (auto)** | `web/tests/join-page.test.cjs` (tests `BarathonWsClient` + garde anti-course REST) |
| 4 | Zéro boucle infinie post-clôture / révocation (`1000`, `1008`, `1006` + REST `401`/`403`/`404`/terminal) | **PASS (auto)** | `web/tests/join-page.test.cjs` + `backend/tests/test_web_pilot_mixed.py` |
| 5 | GPS opt-in bidirectionnel throttlé (`>= 8 s` / `>= 10 m`), uniquement `started` + `visible` + `wsConnected` | **PASS (auto)** | `web/tests/join-page.test.cjs` + `backend/tests/test_web_pilot_mixed.py` + recette locale HTTPS/WSS |
| 6 | Refus & arrêt GPS propres (non bloquant, `clearWatch` immédiat arrière-plan / offline / révocation / clôture) | **PASS (auto)** | `web/tests/join-page.test.cjs` |
| 7 | Fraîcheur & purge marqueurs amis (remplacement complet `onopen` + snapshot, `FRIEND_LOCATION_EXPIRED`, purge clôture) | **PASS (auto)** | `web/tests/join-page.test.cjs` + `backend/tests/test_web_pilot_mixed.py` |
| 8 | Invariant RGPD strict (zéro coordonnée GPS en DB, `localStorage`, `sessionStorage`, cookies, caches ou logs) | **PASS (auto)** | `sanitizeGuestSessionForStorage`, assertion `localStorage` dans `web/tests/join-page.test.cjs`, `test_postgres_real_integration.py` |
| 9 | Carte Leaflet client-only sans erreur SSR + fallback vue liste | **PASS (auto)** | `GuestBarathonMap.tsx` chargé via `next/dynamic({ ssr: false })` + `npm run build` (16/16 pages) |
| 10 | Réduction de pression réseau (polling de secours `35 s` uniquement si WS saine, arrêté en terminal/révoqué) | **PASS (auto)** | `web/src/app/join/[code]/page.tsx` (`QUIET_POLL_INTERVAL_MS = 35_000`) |
| 11 | Non-régression stricte (`pytest`, `web tsc`, `mobile tsc`, `web build`, `join-page.test.cjs`, non-root, `/delete-account`, `/photo-capture`, `/admin`, EAS workflow) | **PASS (auto)** | Voir §4 ci-dessous |
| 12 | Recette physique iPhone (Safari + Expo Go) & Android (Chrome + Expo Go) — Gate 0 + P1 à P6 | **EN ATTENTE (HUMAIN)** | **Non exécutée par l'agent** (pas d'appareils physiques). Protocole détaillé en §6. |

---

## 3. Liste exacte des fichiers modifiés et créés

### Fichiers créés
- `web/src/lib/barathon/types.ts` — Contrat TypeScript aligné API/WSS + helpers purs (validation coordonnées, throttling GPS, assainissement session, fraîcheur, tri d'étapes).
- `web/src/lib/barathon/wsClient.ts` — Client WebSocket résilient (singleton, heartbeat `15 s / 10 s`, backoff+jitter `1 s -> 15 s`, reprise premier plan/réseau, réconciliation REST sur `1006`/`1008`/`1000`).
- `web/src/lib/barathon/useGuestGeolocation.ts` — Hook GPS opt-in au premier plan avec arrêt immédiat et zéro persistance.
- `web/src/components/barathon/GuestBarathonMap.tsx` — Carte Leaflet client-only responsive avec marqueurs étapes/amis/local, tuiles de secours et fallback liste.
- `web/src/app/join/page.tsx` — Page mobile-first de saisie de code d'invitation redirigeant vers `/join/[code]`.
- `backend/tests/test_web_pilot_mixed.py` — Tests backend d'intégration mixte organisateur mobile / invité web (GPS bidirectionnel, étapes, expiration, révocation avec broadcast `FRIEND_LOCATION_EXPIRED`, clôture, isolation inter-barathons, RBAC, non-régression `PhotoSecureGuest`).
- `docs/web-pilot-001/REPORT.md` — Présent rapport.

### Fichiers modifiés
- `web/src/app/join/[code]/page.tsx` — Refonte du compagnon invité live (réconciliation REST `AbortController`, branchement `BarathonWsClient`, `useGuestGeolocation`, `GuestBarathonMap`, switcher accessible Parcours/Carte, vue terminale sans faux bandeau hors-ligne, vue révocation).
- `web/next.config.ts` — Ajout des en-têtes `Referrer-Policy: no-referrer` et `Cache-Control: no-store, ...` sur `/join` et `/join/:path*`, en conservant `/photo-capture` à l'identique.
- `web/tests/join-page.test.cjs` — Extension de 1 à 10 tests automatisés couvrant tout le périmètre Lot 1.
- `backend/app/api/routes/barathons.py` — Diffusion de `FRIEND_LOCATION_EXPIRED` à la room lors d'une révocation `DELETE /{barathon_id}/participants/{user_id}` (+10/-1 lignes).

### Périmètres explicitement préservés (0 modification)
- `mobile/` (code applicatif, configuration Expo `@pubrush-tester/mobile`, et régression mobile `ux-nav-001` non touchée conformément au mandat).
- `.github/workflows/deploy.yml` (EAS Update `preview` iOS/Android intact).
- `pubrush-k8s/` (aucune mutation cluster, aucun manifeste multipod appliqué).
- `web/Dockerfile` (`USER nextjs` UID 1001 et mode `standalone` préservés).
- Routes existantes `/delete-account`, `/photo-capture`, `/admin`, `/login`, `/profile`, `/`.
- Workspace principal (`/Users/baptistebriziou/Projects/pubrush`) et travail local `mobile/tests/timer-reconnect.test.cjs` préservés à l'identique (SHA-256 vérifié avant et après : `1b72899d7506717d138854c84e2748b738fc52c6637795f899275f13dc5284d3`).

---

## 4. Résultats des tests et recette isolée HTTPS/WSS

| Contrôle | Commande | Résultat |
|---|---|---|
| Tests web (unitaires + intégration DOM) | `cd web && node --test tests/join-page.test.cjs` | **PASS — 10/10** (`816 ms`) |
| TypeScript web | `cd web && npx tsc --noEmit` | **PASS — 0 erreur** |
| Build Next.js standalone | `cd web && npm run build` | **PASS — 16/16 pages générées**, sortie `.next/standalone/server.js` valide |
| Suite backend complète (incl. Photo Mystère & mixte) | `cd backend && PYTHONPATH=. .venv/bin/pytest` | **PASS — 198 passed, 1 skipped** (`10,96 s`) |
| TypeScript mobile | `cd mobile && npx tsc --noEmit` | **PASS — 0 erreur** |
| Recette locale isolée HTTPS/WSS + Next.js standalone | Backend FastAPI TLS/WSS sur SQLite éphémère + Next.js standalone (`server.js`), zéro prod | **PASS** : `/join`, `/join/DEMO123`, `/photo-capture`, `/delete-account` (`HTTP 200`), en-têtes `no-store` + `no-referrer`, CORS, `PING/PONG`, GPS bidirectionnel, révocation `FRIEND_LOCATION_EXPIRED`, `BARATHON_NEXT_STEP`, clôture `BARATHON_STOPPED`. |

---

## 5. Limites restantes connues

1. **Recette physique non exécutée :** aucun iPhone (Safari + Expo Go) ni Android (Chrome + Expo Go) physique n'a été manipulé par l'agent. Les scénarios Gate 0 et P1–P6 restent obligatoires avant tout merge ou déploiement.
2. **Contrat navigateur premier plan :** sur Safari iOS et Chrome Android, la géolocalisation et la WebSocket sont suspendues écran verrouillé / onglet masqué ; le client web stoppe `watchPosition` à la mise en arrière-plan et resynchronise automatiquement au retour.
3. **Stockage session invité (Lot 1 vs durcissement ultérieur) :** conformément à `WEB-QUALIFICATION-001` §5, le Lot 1 conserve le contrat backend existant (`localStorage` par code + `?token=` WSS, sans nouvelle infra). La migration vers un cookie `HttpOnly` + ticket WSS éphémère reste recommandée avant ouverture grand public (Lot 1B).
4. **Avertissement sécurité Next.js `16.4.2` :** `npm run build` signale un avis de sécurité connu sur `next@16.4.2` (`registry.npmjs.org/-/npm/v1/security/advisories/bulk`). Par discipline de périmètre, la montée de version Next.js n'a pas été mélangée au Lot 1 ; elle est recommandée dans une PR dédiée de maintenance sécurité.
5. **Absence d'environnement staging distant permanent dans K3s :** la recette physique multi-téléphones nécessite une exposition HTTPS/WSS isolée temporaire (procédure en §6).

---

## 6. Instructions de recette physique (Safari iPhone & Chrome Android)

### A. Préparer la cible de recette HTTPS/WSS isolée (0 impact production)
1. **Démarrer le backend isolé** (staging PostgreSQL local) :
   ```bash
   ./pubrush-k8s/staging/staging.sh start
   ```
   *(Backend isolé sur `http://127.0.0.1:18000`, base PostgreSQL dédiée sur `127.0.0.1:15432` — aucune connexion à `api.pubrush.com` ni au cluster K3s.)*
2. **Exposer le backend en HTTPS/WSS temporaire** (ex. Cloudflare Quick Tunnel ou ngrok) :
   ```bash
   cloudflared tunnel --url http://127.0.0.1:18000
   # Noter l'URL obtenue, ex : https://<api-recette>.trycloudflare.com
   ```
3. **Construire et démarrer le web de la branche `feature/web-pilot-001` pointant sur l'API de recette** :
   ```bash
   cd web
   NEXT_PUBLIC_API_URL="https://<api-recette>.trycloudflare.com" npm run build
   PORT=3001 HOSTNAME=127.0.0.1 node .next/standalone/server.js
   ```
4. **Exposer le web de recette en HTTPS** :
   ```bash
   cloudflared tunnel --url http://127.0.0.1:3001
   # Noter l'URL obtenue, ex : https://<web-recette>.trycloudflare.com
   ```
5. **Autoriser l'origine web de recette dans `backend/.env.staging`** :
   Ajouter `ALLOWED_ORIGINS=https://<web-recette>.trycloudflare.com,https://pubrush.com` dans `backend/.env.staging` et redémarrer uniquement le conteneur staging (`docker compose -p pubrush-photo-staging -f pubrush-k8s/staging/docker-compose.staging.yml restart backend-photo`).
6. **Nettoyage en fin de recette :** couper les tunnels et exécuter `./pubrush-k8s/staging/staging.sh destroy`.

### B. Protocole de recette sur appareils réels (4G/5G cellulaire recommandé)
**Prérequis :** 1 iPhone (Safari + Expo Go SDK 58), 1 Android (Chrome + Expo Go SDK 58).

| # | Scénario | Manipulation | Critère PASS |
|---|---|---|---|
| **G0** | **Expo Go à froid sans Metro ni Mac** | Couper Metro, éteindre/mettre en veille le Mac. En 4G/5G, ouvrir Expo Go SDK 58 sur iPhone puis Android -> `@pubrush-tester/mobile` branche `preview` (ou permaliens groupe iOS `e8e67ef8-...` / Android `497d829e-...`). | L'app charge Build #89 (`4d2c62c`), affiche l'accueil et fonctionne sur les deux OS. |
| **P1** | **Lien, code, pseudo & reload** | Ouvrir `https://<web-recette>/join`, saisir le code du barathon de recette, puis rejoindre avec un pseudo sur Safari iPhone et Chrome Android. Recharger la page (pull-to-refresh). Tenter le même pseudo dans un onglet privé. | Même identité conservée après reload ; collision pseudo affiche un message clair (`409`) ; code invalide affiche `Barathon introuvable`. |
| **P2** | **GPS refusé puis activé (bidirectionnel)** | Cliquer « Activer GPS » -> **Refuser** une première fois -> vérifier parcours + carte + itinéraire piéton. Autoriser ensuite le GPS dans les réglages navigateur et réactiver « Activer GPS ». | Refus non bloquant ; après accord, le marqueur invité web apparaît côté organisateur et réciproquement (< 10 s), sans coordonnées dans `localStorage`. |
| **P3** | **Carte interactive & changement d'étape** | Basculer sur l'onglet « Carte » puis « Parcours ». L'organisateur avance à l'étape suivante (`next-step`). | L'étape active et le compteur de progression se mettent à jour en `< 3 s` sans rechargement sur Safari et Chrome. |
| **P4** | **Verrouillage écran (60–90 s) & expiration** | Verrouiller iPhone et Android 75 s pendant que l'organisateur avance d'une étape. Déverrouiller et revenir sur l'onglet. | GPS arrêté pendant le verrouillage ; au retour, reconnexion WSS auto, étape à jour en `<= 5 s`, aucun marqueur expiré (> 60 s) figé. |
| **P5** | **Perte réseau / mode avion** | Activer le mode avion 15 s puis rétablir la 4G. | Bandeau « Connexion réseau perdue » affiché, liste consultable ; au retour réseau, reconnexion auto + disparition du bandeau + synchro en `<= 5 s`. |
| **P6** | **Révocation & clôture** | Exclure un invité test (vérifier écran « Accès interrompu » + disparition de son pin chez l'autre participant). Puis terminer le barathon (`/finish`). | Écran « Barathon terminé ! » sans bandeau hors-ligne, GPS arrêté, positions amis vidées, zéro reconnexion en boucle. |
| **P7** | **Non-régression web critique** | Ouvrir `/delete-account` et `/photo-capture` sur Safari iPhone et Chrome Android. | Les deux pages chargent et restent pleinement opérationnelles hors application mobile. |

---

## 7. Temps consommé & estimation restante

- **Temps agent réellement consommé :** **~15 min (0,25 h)** — début `2026-12-04T18:40:51Z`, fin `2026-12-04T18:55:30Z` (analyse des rapports, worktree isolé, implémentation modules & UI, ajout broadcast révocation backend, 12 nouveaux tests web/backend, build standalone Next.js, recette isolée HTTPS/WSS, rapport).
- **Estimation du temps humain restant :** **3 à 5 h** :
  - Revue de code & PR : `0,5 – 1 h`
  - Mise en place du tunnel HTTPS/WSS de recette isolée : `0,5 – 1 h`
  - Recette physique iPhone Safari + Chrome Android + Gate 0 Expo Go (G0, P1–P7) et corrections éventuelles mineures de terrain : `2 – 3 h`

---

## 8. Git & Livraison

- **Branche :** `feature/web-pilot-001` (basée sur `origin/main` = `4d2c62c`)
- **Politique de livraison respectée :** aucun push sur `main`, aucune fusion automatique, aucun déploiement production, aucune mutation Kubernetes/PostgreSQL.
