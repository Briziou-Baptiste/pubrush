# PubRush — WEB-PILOT-001 (Rapport d'implémentation & correctifs C1 à C4 — Lot 1)

**Date :** 12 décembre 2026 *(implémentation initiale le 4 décembre 2026, C1/C2 le 11 décembre 2026, correctifs C3 et C4 PR #6 le 12 décembre 2026)*
**Branche :** `feature/web-pilot-001` (créée depuis `origin/main` = `4d2c62cf995d1f8a01951b15782c442cb9cc7484`)  
**PR :** https://github.com/Briziou-Baptiste/pubrush/pull/6  
**C4 —** Les trois anomalies GPS relevées lors de la contre-revue du HEAD C3 sont reproduites sur `ca7b459` et corrigées dans cette révision. Les vérifications C4 et leurs hypothèses figurent à la section 1quater.

---

## 1. Tableau des anomalies Codex (PR #6) et preuves de correction (`WEB-PILOT-001-C1`)

| # | Anomalie relevée (PR #6) | Gravité | Correction appliquée | Preuve automatisée |
|---|---|---|---|---|
| 1 | **Fermeture WSS `1008` avec REST bloqué/en échec** : GPS et « En direct » maintenus, JWT laissé en `localStorage` | **P1** | `wsClient.ts` appelle `stopPermanent("revoked")` + `onImmediateClose({ code: 1008, isRevoked: true })` **avant** toute lecture REST ; `page.tsx` supprime immédiatement le JWT de `localStorage` et passe `isRevoked = true` ; `useGuestGeolocation.ts` conditionne `canWatch` à `wsConnected === true` et appelle `clearWatch` immédiatement (avec garde de génération contre callbacks tardifs). Lecture REST bornée (`8 s`) uniquement pour raffiner vers `closed_terminal`. | `web/tests/join-page.test.cjs` · `[Codex P1 #1a]` PASS |
| 2 | **Fermeture WSS `1000` avec REST en erreur (`500`/réseau)** : GPS restait actif et reconnexion/état actif résiduel | **P1** | `wsClient.ts` appelle `stopPermanent("closed_terminal")` + `onImmediateClose({ code: 1000, isTerminal: true })` **avant** REST ; `page.tsx` verrouille `terminalLocked = true` de façon irréversible, coupe GPS et affiche l'écran de fin sans bandeau hors-ligne/reconnexion même si REST renvoie `500`. | `web/tests/join-page.test.cjs` · `[Codex P1 #1b]` PASS |
| 3 | **Fermeture WSS `1006` / coupure réseau avec REST bloqué + callback GPS tardif** | **P1** | `wsClient.ts` quitte `"connected"` avant tout `await` ; `useGuestGeolocation.ts` coupe `watchPosition` dès `wsConnected === false` et incrémente `watchGenRef` dans `clearCurrentWatch()`, éliminant tout callback navigateur tardif. | `web/tests/join-page.test.cjs` · `[Codex P1 #1c]` PASS |
| 4 | **Courses REST / WSS** : `by-code` tardif réouvrant un barathon clos ; détail REST obsolète écrasant une étape WSS plus récente | **P1** | Chaque requête REST (`loadPreview` et `reconcileBarathonState`) est bornée par `AbortController` (`8 s`) et liée au couple `(code, sessionKey, connectionGen, stateVersion)`. Chaque événement métier WSS incrémente `stateVersionRef` et annule les requêtes REST antérieures. Les états terminaux sont irréversibles (`terminalLockedRef`) pour la session. | `web/tests/join-page.test.cjs` · `[Codex P1 #2]` + test garde `AbortController / seq` PASS |
| 5 | **Concurrence de reconnexion & timeout négociation WSS** : `online`/`visibilitychange`/`pageshow` simultanés remplaçant une socket `CONNECTING`, ou négociation/REST bloquée | **P1** | `BarathonWsClient.recoverConnection()` est mutualisée en single-flight (`recoveryInFlight`), **préserve** une négociation `CONNECTING` déjà en cours, borne la négociation (`handshakeTimeoutMs = 10 s`, fermeture `4002`) et borne toute réconciliation (`reconcileTimeoutMs = 8 s`). | `web/tests/join-page.test.cjs` · `[Codex P1 #3]` PASS |
| 6 | **Confidentialité cartographique & journaux JWT** : recentrage sur `localPosition`/amis pilotant les tuiles CARTO/OSM ; `SensitiveDataFilter` incompatible avec `uvicorn.logging.AccessFormatter` (5-tuple) | **P1** | `GuestBarathonMap.tsx` calcule `center`, `fitBounds`, `maxBounds` (`maxBoundsViscosity: 1.0`) et `tileLayer(..., { bounds })` **exclusivement** depuis les étapes publiques du parcours (`computeRouteTileBounds`). Bouton « Moi » remplacé par « Étape » (étape publique active). Marqueurs personnels/amis rendus uniquement en DOM client. `backend/app/core/logging_filter.py` préserve le 5-tuple `uvicorn.access` tout en masquant `token=`/`token%3D`/`Bearer`. | `web/tests/join-page.test.cjs` · `[Codex P1 #4]` PASS ; `backend/tests/test_web_pilot_mixed.py` · `test_uvicorn_access_and_error_logs_redact_synthetic_jwt` PASS ; recette locale HTTPS/WSS (`UVICORN_JWT_LOG_REDACTION_ZERO_LEAK`) PASS |
| 7 | **Débit GPS, charge Traefik (30 invités / 1 IP) & âge réel des snapshots** | **P2** | Plafond temporel strict `GPS_MIN_COOLDOWN_MS = 5_000 ms` indépendant de la distance (15 s rafraîchissement stationnaire, 10 m déplacement >= 5 s). Mutualisation des réconciliations REST en vol, `/my-role` uniquement sur `open`/`started`/`manual`, `BARATHON_NEXT_STEP` appliqué directement sans rafale REST, polling de secours `60 s ± 15 %` (~30 req/min pour 30 invités sur 1 IP < 100 req/min Traefik). Extension additive rétrocompatible mobile (`age_seconds`, `updated_at`) dans `WSManager` et `ws.py` + `computeFriendReceivedAt()` côté web empêchant toute prolongation artificielle du TTL 60 s. | `web/tests/join-page.test.cjs` · `[Codex P2]` + tests `types` PASS ; `backend/tests/test_web_pilot_mixed.py` · `test_snapshot_preserves_real_age_and_mobile_compatible_fields` PASS |
| 8 | **Échec CI #90 (`actions/setup-python` Python 3.9 sur `ubuntu-latest`)** | **CI Blocker** | Commit dédié alignant `.github/workflows/deploy.yml` sur `python-version: '3.11'` (cohérent avec `backend/Dockerfile` `python:3.11-slim`). Toutes les validations backend/mobile/web, l'interdiction de publication EAS sur PR, `@pubrush-tester/mobile` et la publication EAS Preview sur `main` sont strictement préservées. Zéro déploiement K8s réintroduit. | Commit isolé `009a767` + exécution CI GitHub vérifiée sur `feature/web-pilot-001` |

---

## 1bis. Tableau des 5 blocages résiduels C2 (`966900d`) et preuves de correction (`WEB-PILOT-001-C2`)

Les courses asynchrones partagent une cause racine commune (absence d'époque de session synchrone + contrôleurs `AbortController` non mutualisés + lecture `res.json()` hors délai). Le correctif unifie ces mécanismes autour d'une époque de session (`sessionEpochRef` + `mountedRef` + `revokedRef` synchrone + `abortAllSessionRequests()`), d'un primitif HTTP borné jusqu'au corps complet (`fetchJsonWithTimeout`) et d'un état explicite de rattrapage post-reconnexion (`needsCatchupReconcileRef` + `hasOpenedWsOnceRef`).

| # | Anomalie résiduelle C2 (`966900d`) | Gravité | Cause commune & correction appliquée | Preuve avant / après |
|---|---|---|---|---|
| C2-1 | **JWT réécrit après révocation pendant `/my-role`** : `roleController` local non annulé et aucune revérification de session après `await roleRes.json()` avant `localStorage.setItem` | **P1** | Suivi centralisé `roleAbortRef` / `joinAbortRef` / `reconcileAbortRef` annulés via `abortAllSessionRequests()`, mise à jour synchrone `revokedRef.current = true` + incrément `sessionEpochRef` dans `lockRevokedState` / `lockTerminalState` / reset / unmount, et vérification systématique `isSessionContextValidForWrite(ctx)` **après chaque `await`** (y compris après `res.json()`), avant toute écriture React ou `localStorage`. | `web/tests/join-page.test.cjs` · `[Codex C2 P1 #1]` : **FAIL** sur `966900d` (`roleFetchSignal.aborted === false` + réécriture `localStorage`), **PASS** après correction (sous-cas A `fetch` en vol + sous-cas B `res.json()` en attente). |
| C2-2 | **Rattrapage d'étapes manqué à la reconnexion** : un `BARATHON_NEXT_STEP` reçu pendant la réconciliation `"open"` annulait celle-ci et sautait la resynchronisation lorsque `completed_stop_id` existait déjà localement | **P1** | Ajout de `needsCatchupReconcileRef` + `hasOpenedWsOnceRef` (garantissant un rattrapage complet post-abonnement sur chaque reconnexion, même si un `reconcile("online")` pré-handshake avait réussi), garde de génération sur la mutualisation `inFlightReconcileRef`, et helper pur `isStepEventConsistentLocally()` détectant tout trou de continuité (étape antérieure non validée, `next_stop_id` / `next_stop_index` incohérent, statut `!== "started"`). En régime établi sain, un `BARATHON_NEXT_STEP` contigu reste à **0 requête REST** (budget Traefik 30 invités préservé). | `web/tests/join-page.test.cjs` · `[Codex C2 P1 #2]` : **FAIL** sur `966900d` (rattrapage perdu malgré `completed_stop_id=2` connu), **PASS** après correction (`Bar Un` & `Bar Deux` validés, `Bar Trois Remplacé Offline` actif, et 0 REST en régime établi). |
| C2-3 | **Confidentialité Leaflet (`autoPanOnFocus` & `Popup.autoPan`)** : le focus clavier ou l'ouverture d'un popup sur un marqueur GPS déplaçait le viewport vers les coordonnées personnelles | **P1** | `GuestBarathonMap.tsx` désactive `autoPanOnFocus: false` sur tous les marqueurs GPS (personnel et amis), `{ autoPan: false, keepInView: false }` sur tous leurs `bindPopup()`, `interactive: false` sur le cercle de précision local, et maintient `tileLayerRef.current.options.bounds` aligné sur les étapes publiques uniquement. | `web/tests/join-page.test.cjs` · `[Codex C2 P1 #3]` avec le **vrai moteur Leaflet 1.9.4** (`node_modules/leaflet`) : **FAIL** sur `966900d` (déplacement latitude `43.610 -> 43.5959` vers GPS personnel), **PASS** après correction (centre bit-à-bit identique et ensemble exact des URLs de tuiles CARTO **100 % identique** à la référence sans GPS). |
| C2-4 | **Timeout REST 8 s relâché dès les en-têtes** : `fetchWithTimeout` effaçait le timer dans `.finally()` avant `res.json()`, laissant une lecture de corps bloquée sans limite | **P2** | Nouveau module `web/src/lib/barathon/http.ts` (`fetchJsonWithTimeout`, `REST_TIMEOUT_MS = 8_000`) maintenant un unique délai de 8 s jusqu'à la consommation complète du corps JSON (succès et erreurs), avec course sur `AbortSignal` et `clearTimeout` exclusivement dans `finally` après lecture complète. Utilisé partout dans `page.tsx` (`loadPreview`, `/barathons/{id}`, `/my-role`, `join-guest`). | `web/tests/join-page.test.cjs` · `[Codex C2 P2 #4]` : **PASS** (headers résolus + `res.json()` bloqué -> `AbortController` déclenché et rejet `AbortError` au délai, pour réponses 2xx et 5xx). |
| C2-5 | **Expiration GPS non conservatrice** : délai de transport et incertitude d'horloge ignorés lorsque `age_seconds` était présent, horloge retardée bornée à `0`, et purge cliente décalée jusqu'à 10 s | **P2** | Voir durcissement complet C3 ci-dessous (`MonotonicClockTracker` + calibration RTT `PING/PONG` + rejet fail-closed). | Remplacé et étendu par `[Codex C3 P2]`. |

---

## 1ter. Tableau des 2 anomalies résiduelles C3 (`88c6c1c`) et preuves de correction (`WEB-PILOT-001-C3`)

Les 4 corrections validées C1/C2 (`C2-1` révocation/époque de session, `C2-2` rattrapage post-reconnexion, `C2-3` confidentialité Leaflet `autoPanOnFocus`/`Popup.autoPan`, `C2-4` timeout REST 8 s corps JSON inclus) sont inchangées et leurs preuves sont réutilisées.

| # | Anomalie résiduelle C3 (`88c6c1c`) | Gravité | Correction appliquée | Preuve automatisée (vs limites physiques) |
|---|---|---|---|---|
| C3-1 | **Recette mobile cassée sur origine partagée** : `REPORT.md` indiquait `EXPO_PUBLIC_API_URL=https://<mac>.<tailnet>.ts.net` sans `/api-proxy`, routant `POST /login` et `/register` du mobile vers Next.js au lieu de FastAPI ; absence de vérification `X-Forwarded-For` / `Tailscale-Funnel-Request` lorsque `tailscale serve` passe par loopback `127.0.0.1` | **P1** | Procédure de recette corrigée vers `EXPO_PUBLIC_API_URL=https://<hôte>.ts.net/api-proxy` (et `NEXT_PUBLIC_API_URL="https://<hôte>.ts.net/api-proxy"`). `private-recette-proxy.mjs` normalise le préfixe `/api-proxy` pour REST (`/api-proxy/login`, `/api-proxy/register`, `/api-proxy/me`, `/api-proxy/barathons/...`) et WSS (`/api-proxy/ws/me`, `/api-proxy/ws/barathons/{id}`) tout en gardant `/login` web sur Next.js, et ajoute `authorizeRecetteRequest()` refusant `403` sur `Tailscale-Funnel-Request` ou toute IP publique dans `remoteAddress` / `X-Forwarded-For` / `X-Real-IP` / `Forwarded`. Distribution EAS Preview (`@pubrush-tester/mobile`) et URL de production (`api.pubrush.com`, `pubrush.com`) strictement préservées. | `web/tests/recette-proxy.test.cjs` · `[Codex C3 P1]` (3/3 PASS : routage réel `api.ts`/`apiClient.ts`/`webSocket.service.ts` dont `login`/`register`/WSS, contraste échec sans `/api-proxy`, ACL Tailnet/Funnel HTTP+WS, préservation prod/EAS) + recette locale réelle `uvicorn` + Next.js standalone (`C3_REAL_STACK_MOBILE_AND_WEB_HTTPS_WSS_E2E_PASS`). *Limite : téléphone physique + Tailscale daemon actif non exécutés ici (`Tailscale is stopped`).* |
| C3-2 | **Expiration GPS vulnérable au décalage d'horloge client et aux changements d'horloge** : `Date.now()` utilisé pour la borne d'âge et les échéances locales acceptait un snapshot 55 s + 6 s de transit avec horloge client `-8 s` (`53 s` observés), sous-estimait une mise à jour retardée de 10 s avec horloge `-20 s` à `2 s`, et acceptait des positions sans référence temporelle fiable | **P2** | Remplacement de l'heuristique fixe 2 s (`computeFriendReceivedAt`) par une borne causale conservatrice (`calibrateServerClockFromProbe` via `PING`/`PONG` `server_time` borné à `RTT <= 10 s` + borne causale de connexion `connect_snapshot`, dérive `500 ppm` + quantification `50 ms`) et référence temporelle **monotone** (`MonotonicClockTracker` basé sur `performance.now()` + progression conservatrice `max(deltaMono, deltaWall)` en reprise de veille). Côté backend (`manager.py`/`ws.py`), suivi monotone `time.monotonic()`, purge `>= 60.0 s`, et `server_time` additif sur `PONG` (quand `ping_id` est présent — contrat mobile/legacy `{"type": "PONG"}` préservé), `FRIENDS_LOCATIONS_SNAPSHOT` et `FRIEND_LOCATION_UPDATE`. Rejet **fail-closed** dès qu'une position manque de référence fiable, de `updated_at`, ou dépasse 60 s. | `web/tests/join-page.test.cjs` · `[Codex C3 P2]` PASS : reproduction exacte des 2 scénarios Codex (`55 s + 6 s transit / -8 s` rejeté ; `10 s transit / -20 s` borné `<= 50 s` restants), absence de `performance.now()` / régression / `PONG` sans `server_time` / `RTT > 10 s` / `updated_at` manquant rejetés, recul `-120 s` & avance `+70 s` d'horloge, veille `70 s` avec `performance.now()` figée, purge exacte `< 350 ms`. `backend/tests/test_web_pilot_mixed.py` (6/6 PASS dont TTL monotone backend + `server_time`). |

---

## 1quater. Contre-revue C3 et correctif GPS C4

**Base** `ca7b4590316bace5f1ad6869cce0e883d738c658`, PR #6. Le routage de recette C3 reste la référence. Le correctif remplace uniquement le calcul de fraîcheur GPS et traite le cycle de vie des marqueurs.

| Anomalie reproduite sur C3 | Comportement vérifié sur C4 |
| --- | --- |
| Recul de 20 s côté serveur, snapshot de 55 s et 6 s de transit | Le marqueur de 61 s est écarté à la réception puis au rejeu. Un autre point du même snapshot, encore frais, apparaît après le PONG. |
| Veille de 70 s masquée par un recul de 69,9 s côté client et un compteur monotone qui n’avance que de 100 ms | Les marqueurs disparaissent au passage en arrière-plan. À la reprise, une réponse de l’ancienne sonde et des positions accumulées pendant la veille ne réaffichent aucun marqueur périmé. Une position fraîche est acceptée avec la nouvelle sonde. |
| Position fraîche arrivée 100 ms avant le premier PONG valide | Le point reste en mémoire tant que la sonde est en cours. Le client l’évalue à la réception du PONG associé et l’affiche immédiatement si sa durée de vie restante est prouvée. |

### Hypothèses et calcul de l’échéance

- L’âge contractuel commence à la réception de la position par le backend. Le protocole mobile fournit les coordonnées sans horodatage de capture du capteur. Le backend échantillonne la même horloge pour l’ingestion du point et le PONG de salon. Les snapshots conservent cet échantillon. La socket et les positions en mémoire résident dans le même processus serveur. `CLOCK_BOOTTIME` inclut la veille de l’hôte sous Linux. Sur les autres hôtes, le repli `time.monotonic()` suppose que l’hôte de recette reste éveillé. [Horloges Linux](https://www.man7.org/linux/man-pages/man2/clock_gettime.2.html)
- Le navigateur prend l’envoi du PING comme instant le plus précoce possible du PONG serveur. Avec `P` pour cet envoi, `S` pour le PONG serveur, `R` pour l’ingestion serveur et une dérive maximale `d = 0,001` par horloge, l’échéance cliente est `P + (R + 60 000 × (1 − d) − S) × (1 − d)/(1 + d) − 250 ms`. Un terme restant nul ou négatif rejette le point. Une asymétrie quelconque du trajet ou de l’attente côté serveur peut raccourcir la visibilité. Le client exige un identifiant PONG concordant sur la même socket, un RTT de 10 s au plus et une référence âgée de 45 s au plus pour évaluer un nouveau point. Il vérifie la cohérence temporelle entre deux sondes.
- `visibilitychange`, `pagehide/pageshow` et `freeze/resume` invalident la sonde, les positions en attente et les marqueurs. Lors d’une reprise ou d’une reconnexion, une sonde part sans attendre une réconciliation REST. La file garde la dernière position reçue par participant, dans la limite de 100, et respecte les snapshots de remplacement et les notifications d’expiration. Le marqueur personnel, lorsqu’il est activé, attend aussi la confirmation du serveur et suit la même échéance.
- En premier plan continu, la preuve repose sur la cadence des horloges, la visibilité des discontinuités et la marge de 250 ms pour la précision et l’exécution du retrait. Le navigateur doit pouvoir exécuter le retrait. Une veille qui masque les deux horloges et n’émet aucun événement reste indétectable jusqu’au prochain indice, par exemple un PONG incohérent. Une page gelée ne peut pas modifier l’affichage pendant son gel. [Horloge navigateur](https://developer.mozilla.org/en-US/docs/Web/API/Performance/now) · [Cycle de vie de la page](https://developer.chrome.com/docs/web-platform/page-lifecycle-api)

### Preuves de validation

- Les trois tests indépendants C3 reproduisent les trois anomalies sur le HEAD de départ. Le test comportemental C4 les combine avec remplacement du snapshot, expiration en file, rejet d’un PONG non apparié, changement de génération, cycle BFCache, saut d’horloge et expiration par minuteur. Le test de calcul couvre également l’asymétrie du transit, les extrêmes de dérive, les horodatages incohérents et les sondes trop anciennes.
- **23 tests web** et **2 tests ACL/proxy et préservation EAS** passent sous Node 24. Le test proxy réseau complet échoue localement à l’ouverture du port de boucle locale (`EPERM`). La preuve d’HTTPS/WSS réelle de C3 reste documentée ci-dessous. Le proxy et les paramètres mobiles sont identiques au HEAD C3.
- **16 tests backend ciblés** passent sur SQLite. Ils vérifient notamment le snapshot âgé de 55 s après recul d’horloge, l’écart monotone de 61 s au PONG et la conservation des champs mobiles `server_time`, `updated_at` et `age_seconds`. Le PING sans identifiant répond toujours exactement `{"type":"PONG"}`. `tsc --noEmit` passe pour le web et le mobile. Le build Next.js 16.4.2 standalone passe.
- La CI de ce commit est suivie dans les contrôles de la [PR #6](https://github.com/Briziou-Baptiste/pubrush/pull/6/checks). La validation sur téléphones via Tailscale relève de la recette physique.

## 1quinquies. Diagnostic et correctifs recette physique (`WEB-DEVICE-TEST-001-FIX`)

### Axe A — Cartographie (CARTO `API KEY REQUIRED` -> OpenFreeMap Dark + MapLibre GL)
- **Cause racine :** Les requêtes anonymes vers `basemaps.cartocdn.com` renvoient un PNG filigrané « API KEY REQUIRED » (`etag: "wm-da89c20e77c1-dark"`, `2513` octets) en **HTTP 200**. Comme le statut HTTP est `200`, Leaflet ne déclenchait jamais l'événement `tileerror` vers la bascule OSM de secours. Par ailleurs, la politique `tile.openstreetmap.org` interdit `Referrer-Policy: no-referrer` et déconseille l'usage applicatif commercial sans serveur dédié, alors que la page `/join/[code]` impose strictement `Referrer-Policy: no-referrer`.
- **Comparaison mobile :** L'application mobile utilise `react-native-maps` (Apple Maps sur iOS / Google Maps SDK sur Android) sans URL de tuiles CARTO ni clé web CARTO.
- **Solution retenue :** Migration de `GuestBarathonMap.tsx` vers **`maplibre-gl`** avec le style vectoriel sombre gratuit **OpenFreeMap Dark** (`https://tiles.openfreemap.org/styles/dark`) : licence open-source/ODbL autorisant l'usage commercial, zéro clé API, zéro compte/cookie, compatible `Referrer-Policy: no-referrer`, attribution `OpenFreeMap © OpenMapTiles Data from OpenStreetMap`.
- **Confidentialité & périmètre :** `mapStyle.ts` résout la TileJSON avec `referrerPolicy: "no-referrer"` et borne chaque source vectorielle/raster (`bounds`) + `transformRequest` exclusivement aux étapes publiques (`computeRouteTileBounds`). Les popups utilisent `focusAfterOpen: false` pour ne jamais déplacer la caméra vers un marqueur GPS. Un indicateur non bloquant informe si la position GPS ou celle d'un participant se situe hors du périmètre du parcours.

### Axe B — GPS et synchronisation temps réel (P2 / P3)
- **Cause commune P2 + P3 en staging :** Deux barathons actifs (`status = 'started'`) existaient simultanément pour `tester_creator` (`id=1 STAG01` et `id=2 STAG02` créé en backup). Le mobile interrogeait `GET /barathons/my/active` (`ORDER BY started_at DESC NULLS LAST, id DESC`) et ouvrait le barathon **`2` (`STAG02`)**, tandis que l'invité web rejoignait `/join/STAG01` (barathon **`1`**). Le `POST /barathons/2/next-step` et la salle WSS `/ws/barathons/2` ne pouvaient donc pas atteindre `/ws/barathons/1`. Aucun blocage proxy, aucune erreur RBAC et aucune anomalie de calibration C4 n'ont été observés sur le salon `1` (qui recevait bien les positions GPS et les `PONG` avec `server_mono_ms`).
- **Bug applicatif mobile corrigé (GPS avant ouverture WSS) :** Dans `ActiveBarathonScreen.tsx`, l'effet d'envoi GPS s'exécutait dès le premier fix GPS alors que la socket `/ws/barathons/{id}` était encore en `CONNECTING` (`isSousSolMode` initialisé à `false`). `sendBarathonLocation()` ignorait l'envoi sans retourner d'état, mais `lastLocationSentRef` était tout de même mis à jour, perdant la position initiale jusqu'au prochain seuil de déplacement/8 s. Désormais `sendBarathonLocation()` renvoie un booléen et `ActiveBarathonScreen.tsx` attend `barathonWsConnected === true` avant d'émettre et de mémoriser `lastLocationSentRef`.
- **Invariant de recette staging :** Maintenir un **unique** barathon `status = 'started'` (`STAG01`, `id=1`) et laisser `STAG02` (`id=2`) en `status = 'planned'` ; nettoyer les invités factices avant retest.

---

## 2. Liste des fichiers créés et modifiés sur `feature/web-pilot-001`

### Commit CI dédié
- `.github/workflows/deploy.yml` — `python-version: '3.9'` -> `'3.11'` (1 ligne).

### Pilote web & durcissements C1 / C2 / C3
- `web/src/lib/barathon/http.ts` — Primitif HTTP `fetchJsonWithTimeout` maintenant le timeout 8 s jusqu'à la consommation complète du corps JSON (2xx & erreurs).
- `web/src/lib/barathon/types.ts` — Contrat API/WSS (`server_time`, `ping_id`), `MonotonicClockTracker`, `calibrateServerClockFromProbe`, `computeConservativeFriendDeadline` (borne causale RTT + dérive + rejet fail-closed sans référence fiable, TTL monotone 60 s), `getNextFriendExpiryDelayMs`, `pruneStaleFriendLocations`, `computeRouteTileBounds`, `isStepEventConsistentLocally`, plafond GPS strict `5 s` / `15 s` / `10 m`, assainissement session RGPD.
- `web/src/lib/barathon/wsClient.ts` — Client WebSocket résilient (singleton, arrêt immédiat avant REST sur `1000`/`1008`/`1006`, single-flight recovery, préservation `CONNECTING`, `handshakeTimeoutMs`, `reconcileTimeoutMs`, heartbeat `15 s / 10 s`, sonde `PING`/`ping_id` dès `onopen` et sur reprise/discontinuité d'horloge, backoff+jitter `1 s -> 15 s`).
- `web/src/lib/barathon/useGuestGeolocation.ts` — Hook GPS opt-in conditionné à `wsConnected`, garde générationnelle anti-callbacks tardifs, zéro persistance.
- `web/src/lib/barathon/mapStyle.ts` — Résolution `no-referrer` du style OpenFreeMap Dark et pare-feu de tuiles (`clampStyleToRouteBounds`, `isTileUrlAllowedForRouteBounds`) bornant toutes les requêtes au périmètre public des étapes.
- `web/src/components/barathon/GuestBarathonMap.tsx` — Carte MapLibre GL client-only (OpenFreeMap Dark, zéro clé API) strictement bornée au périmètre des étapes (`maxBounds`, `source.bounds`, `transformRequest`, `Popup { focusAfterOpen: false }`, zéro requête guidée par le GPS personnel/amis) + indicateur hors-périmètre et support fraîcheur monotone (`monoNowMs`).
- `web/src/app/join/page.tsx` — Saisie de code d'invitation.
- `web/src/app/join/[code]/page.tsx` — Compagnon invité live avec époque de session synchrone (`sessionEpochRef`, `revokedRef`, `roleAbortRef`), rattrapage garanti post-reconnexion (`needsCatchupReconcileRef`, `hasOpenedWsOnceRef`), timeout REST 8 s corps inclus, file d'attente pré-calibration bornée, rejet fail-closed sans référence temporelle fiable, purge immédiate à la reprise de veille et purge monotone à échéance exacte.
- `web/next.config.ts` — `Referrer-Policy: no-referrer` et `Cache-Control: no-store` sur `/join`, `/join/:path*` et `/photo-capture`.
- `web/tests/join-page.test.cjs` — 22 tests comportementaux automatisés (dont moteur Leaflet 1.9.4 réel, C2-1..4 et C3 P2 complet).
- `web/tests/recette-proxy.test.cjs` — 3 tests automatisés C3 P1 (ACL Tailscale/Funnel, routage REST/WSS réel des modules mobile `api.ts`/`apiClient.ts`/`webSocket.service.ts` avec `/api-proxy`, préservation EAS Preview et URL de production).
- `backend/app/api/routes/barathons.py` — Diffusion `FRIEND_LOCATION_EXPIRED` à la révocation `DELETE /{id}/participants/{user_id}`.
- `backend/app/websocket/manager.py` & `backend/app/api/routes/ws.py` — Suivi monotone backend (`time.monotonic()`), purge stricte `>= 60.0 s`, `age_seconds`/`updated_at` conservateurs, `server_time` additif sur `FRIENDS_LOCATIONS_SNAPSHOT`, `FRIEND_LOCATION_UPDATE`, et `PONG` (quand `ping_id` fourni ; `{"type": "PONG"}` préservé pour mobile/legacy).
- `backend/app/core/logging_filter.py` — Correction compatibilité `uvicorn.logging.AccessFormatter` (5-tuple) + masquage `token=`/`token%3D`/`Bearer`.
- `backend/tests/test_web_pilot_mixed.py` — 6 tests d'intégration mixte (GPS, étapes, expiration stricte 60 s, TTL monotone backend, `server_time`, révocation, isolation, RBAC, Photo Mystère, `age_seconds`, redaction uvicorn).
- `docs/web-pilot-001/private-recette-proxy.mjs` — Reverse-proxy HTTPS/WSS privé de recette (routage `/api-proxy` pour mobile REST/WSS vs `/login` web, `authorizeRecetteRequest` refusant `403` sur IP publiques, `Tailscale-Funnel-Request` et `X-Forwarded-For` non privés, masquage JWT `token=[REDACTED]` / `Bearer [REDACTED]`).
- `docs/web-pilot-001/REPORT.md` — Présent rapport.

### Correctif mobile ciblé (`WEB-DEVICE-TEST-001-FIX`)
- `mobile/src/features/active_barathon/services/webSocket.service.ts` & `ActiveBarathonScreen.tsx` — Retour booléen de `sendBarathonLocation` et attente de `barathonWsConnected` avant mémorisation de `lastLocationSentRef` (corrige la perte du premier fix GPS pendant le handshake WSS).
- `mobile/tests/gps-ws-handshake.test.cjs` — Tests unitaires de non-régression pour le handshake GPS/WSS.

### Périmètres explicitement préservés (0 modification)
- Configuration `@pubrush-tester/mobile`, distribution EAS Preview et tests existants dont `mobile/tests/timer-reconnect.test.cjs`.
- `pubrush-k8s/` (aucune mutation K8s ni manifeste multipod appliqué).
- `web/Dockerfile` (`USER nextjs` UID 1001 et `standalone` intacts).
- `/delete-account`, `/photo-capture`, `/admin`, `/login`, `/profile`, `/`.

---

## 3. Résultats historiques jusqu’à C3 et recette isolée HTTPS/WSS

| Contrôle | Commande | Résultat |
|---|---|---|
| Tests web (C1 + C2 + C3 GPS monotone + vrai moteur Leaflet 1.9.4 + proxy recette/mobile) | `cd web && node --test tests/join-page.test.cjs tests/recette-proxy.test.cjs` | **PASS — 25/25** |
| TypeScript web | `cd web && npx tsc --noEmit` | **PASS — 0 erreur** |
| Build Next.js standalone | `cd web && npm run build` | **PASS — 16/16 pages**, `.next/standalone/server.js` |
| Tests backend complets (incl. Photo Mystère, mixte, expiration monotone 60 s, `server_time`, logs uvicorn) | `cd backend && PYTHONPATH=. .venv/bin/pytest` | **PASS — 202 passed, 1 skipped** |
| Tests scripts Monopod *(preuve C1 réutilisée — 0 modification `pubrush-k8s/`)* | `python -m unittest discover -s pubrush-k8s/monopod/tests -v` | **PASS — 26/26 OK (C1)** |
| TypeScript mobile | `cd mobile && npx tsc --noEmit` | **PASS — 0 erreur** |
| Recette locale privée HTTPS/WSS sur stack réelle (`uvicorn` + Next.js standalone + `private-recette-proxy.mjs` + vrais modules mobiles `api.ts`/`apiClient.ts`/`webSocket.service.ts`) | `EXPO_PUBLIC_API_URL=https://127.0.0.1:18591/api-proxy` devant FastAPI SQLite éphémère + Next.js `server.js`, zéro prod, zéro exposition publique | **PASS (`C3_REAL_STACK_MOBILE_AND_WEB_HTTPS_WSS_E2E_PASS`)** : mobile `check-username`, `register` (`201`), `login` (`200` JWT), `me` (`200`), `POST /barathons` (`201`), `start`, WSS `/api-proxy/ws/me` (`101`), WSS `/api-proxy/ws/barathons/{id}` (`101`) + GPS vers invité `/join` calibré `PING/PONG` `server_time` ; `/login` sans préfixe servi par Next.js (`200` HTML) ; rejet `403` sur `Tailscale-Funnel-Request: ?1` et `X-Forwarded-For: 8.8.8.8` ; autorisation `100.88.12.34` ; **0 fuite JWT dans proxy ET uvicorn** (`Bearer [REDACTED]`, `token=[REDACTED]`, `0 ValueError`). |
| Vérification locale Tailscale CLI | `tailscale status` & `tailscale funnel status` | **Funnel désactivé** (`No serve config`, `Tailscale is stopped` — recette sur téléphone physique via Tailnet non exécutée ici). |

---

## 4. Hors périmètre explicitement documenté (non implémenté dans ce lot)

- **`WEB-SECURITY-001` (obligatoire avant ouverture publique) :** migration de la session invitée vers un cookie `HttpOnly`/`Secure`/`SameSite=Lax` + ticket WSS éphémère à usage unique et réduction de durée des jetons invités.
- **Mise à jour de sécurité Next.js :** PR dédiée avant toute exposition publique (avis de sécurité connu sur `next@16.4.2`).
- **Architecture multipod / Redis :** maintenue hors périmètre (production actuellement en monopod `1/1` qualifié).
- **Interface organisateur web :** hors périmètre Lot 1 (l'organisateur utilise Expo Go).
- **Notifications Web Push / PWA :** hors périmètre Lot 1.
- **Régression mobile de navigation après inscription (`RegisterScreen` / `ux-nav-001`) :** hors périmètre, à corriger dans un fix mobile dédié.

---

## 5. Risques résiduels

1. **Recette physique non encore exécutée** sur vrais iPhone (Safari + Expo Go) et Android (Chrome + Expo Go).
2. **Limite plateforme navigateur :** GPS et WSS suspendus écran verrouillé / onglet masqué sur iOS et Android (reprise automatique au retour au premier plan).
3. **Transport privé requis pendant la recette :** les tunnels publics non authentifiés (`*.trycloudflare.com`) sont **interdits** ; la recette physique doit impérativement passer par **Tailscale Serve (Tailnet privé, `funnel` désactivé)** ou, à défaut, un **Cloudflare Tunnel nommé protégé par Cloudflare Access (Zero Trust)** avec journalisation proxy assainie (`docs/web-pilot-001/private-recette-proxy.mjs`).
4. **Durcissements pré-ouverture publique :** `WEB-SECURITY-001` et la mise à jour Next.js restent des prérequis avant exposition publique large.

---

## 6. Instructions de recette physique réellement privée (HTTPS/WSS, 0 exposition publique, 0 impact production)

### A. Préparer la cible HTTPS/WSS privée (Tailnet Tailscale + proxy redacting — zéro tunnel public)
1. **Démarrer le backend staging isolé :**
   ```bash
   ./pubrush-k8s/staging/staging.sh start
   ```
   *(API locale `127.0.0.1:18000`, PostgreSQL dédié `127.0.0.1:15432` — zéro lien avec `api.pubrush.com` ou K3s prod.)*
2. **Activer le Tailnet privé (Mac + iPhone + Android de test uniquement) et vérifier que `funnel` est OFF :**
   ```bash
   tailscale up
   tailscale status
   tailscale funnel status   # Doit indiquer aucune exposition Funnel ("No serve config" / OFF)
   # Vérifier l'URL privée HTTPS Let's Encrypt du Mac : https://<hôte>.ts.net (ex. https://<mac>.<tailnet>.ts.net)
   # NE JAMAIS activer `tailscale funnel` (la cible doit rester 100 % privée au Tailnet).
   ```
3. **Construire et démarrer le serveur Next.js standalone sur la même origine privée HTTPS :**
   ```bash
   cd web
   NEXT_PUBLIC_API_URL="https://<hôte>.ts.net/api-proxy" npm run build
   cp -R public .next/standalone/public
   cp -R .next/static .next/standalone/.next/static
   PORT=3001 HOSTNAME=127.0.0.1 node .next/standalone/server.js
   ```
   *(Le préfixe `/api-proxy` sépare strictement les appels API de la page Next.js `/login`, tout en permettant aussi `/delete-account` et `/photo-capture` sur la même origine.)*
4. **Démarrer le reverse-proxy privé redacting (ACL loopback/Tailnet + blocage Funnel + masquage JWT sur tous les logs HTTP/WSS) :**
   ```bash
   node docs/web-pilot-001/private-recette-proxy.mjs \
     --host 127.0.0.1 --port 18443 \
     --api-target http://127.0.0.1:18000 \
     --web-target http://127.0.0.1:3001 \
     --log-file /tmp/pubrush-recette-proxy.log
   ```
5. **Exposer le proxy redacting uniquement sur le Tailnet privé en HTTPS/WSS (`tailscale serve`) :**
   ```bash
   tailscale serve --bg --https=443 http://127.0.0.1:18443
   tailscale serve status
   tailscale funnel status   # Confirmer Funnel toujours OFF avant de commencer
   ```
   *(Alternative uniquement si Tailscale indisponible : Cloudflare Tunnel **nommé** protégé par une politique **Cloudflare Access Zero Trust** limitant l'accès aux emails des testeurs, avec `--loglevel warn`, pointé vers `http://127.0.0.1:18443`. **Ne jamais utiliser `*.trycloudflare.com` sans authentification.**)*
6. **Mettre à jour `backend/.env.staging` et recréer le conteneur staging** *(un simple `restart` ne recharge pas `env_file` !)* :
   - Définir `ALLOWED_ORIGINS=https://<hôte>.ts.net`
   - Pour tester Photo Mystère en recette : définir `PHOTO_MYSTERY_ENABLED=true`, `PHOTO_MYSTERY_ALLOWLIST=<comptes-test-dedies>`, et pointer l'URL web de capture sur `https://<hôte>.ts.net/photo-capture`.
   - Recréer le conteneur backend staging :
     ```bash
     docker compose -p pubrush-photo-staging -f pubrush-k8s/staging/docker-compose.staging.yml up -d --force-recreate backend-photo
     ```
   - **Vérifier le masquage JWT et le routage `/api-proxy` avant la recette avec un jeton synthétique :**
     ```bash
     curl -sk -H "Authorization: Bearer SYNTHETIC_TEST_JWT" https://<hôte>.ts.net/api-proxy/barathons/999 >/dev/null
     curl -sk -I https://<hôte>.ts.net/login | head -n 1   # Doit rester HTTP 200 (page Next.js)
     curl -sk -H "Tailscale-Funnel-Request: ?1" -o /dev/null -w "%{http_code}\n" https://<hôte>.ts.net/api-proxy/health   # Doit renvoyer 403
     grep -F "SYNTHETIC_TEST_JWT" /tmp/pubrush-recette-proxy.log || echo "OK: 0 fuite proxy"
     docker logs pubrush-photo-staging-backend 2>&1 | grep -F "SYNTHETIC_TEST_JWT" || echo "OK: 0 fuite uvicorn"
     ```
7. **Client organisateur pour les scénarios mixtes (P1–P7) :**
   - **Gate 0 (distribution EAS existante)** s'exécute **séparément** sur la preview déjà publiée de `@pubrush-tester/mobile` (groupes iOS `e8e67ef8-...` et Android `497d829e-...`, sans Metro ni Mac allumé, vers `https://api.pubrush.com` — distribution EAS Preview et URL de production inchangées).
   - **Scénarios mixtes (P1–P7)** : lancer Metro avec `EXPO_PUBLIC_API_URL=https://<hôte>.ts.net/api-proxy` (sans slash final, obligatoire pour que `POST /login`, `POST /register`, `/me` et `WSS /ws/me`, `/ws/barathons/{id}` routent vers FastAPI plutôt que Next.js) et `EXPO_PUBLIC_WEB_URL=https://<hôte>.ts.net/photo-capture`, avec des comptes de test dédiés :
     ```bash
     cd mobile
     EXPO_PUBLIC_API_URL=https://<hôte>.ts.net/api-proxy \
     EXPO_PUBLIC_WEB_URL=https://<hôte>.ts.net/photo-capture \
     npx expo start
     ```
   - *(Note : `InviteFriendsModal.tsx` conserve l'URL de production `https://pubrush.com/join/<CODE>` ; pendant la recette privée, ouvrir `https://<hôte>.ts.net/join/<CODE>` dans Safari iOS / Chrome Android.)*
8. **Nettoyage en fin de recette :**
   ```bash
   tailscale serve reset
   rm -f /tmp/pubrush-recette-proxy.log
   ./pubrush-k8s/staging/staging.sh destroy
   ```

### B. Scénarios physiques (iPhone Safari + Android Chrome, réseau 4G/5G)
- **G0 :** Expo Go SDK 58 à froid sans Metro ni Mac sur les deux groupes `preview` (`@pubrush-tester/mobile`) iOS et Android.
- **P1 :** Invitation `/join` + `/join/[code]`, reload identité conservée, collision pseudo `409`, code inconnu `404`.
- **P2 :** Refus GPS non bloquant -> autorisation GPS opt-in -> visibilité croisée mobile/web, vérification DevTools/proxy que les tuiles CARTO/OSM restent bornées au périmètre des étapes et que `localStorage` ne contient aucune coordonnée GPS.
- **P3 :** Changement d'étape (`next-step`), remplacement et ajout d'étape synchronisés `< 3 s` sans rechargement.
- **P4 :** Verrouillage écran `60–90 s` : arrêt GPS en arrière-plan, reprise `<= 5 s`, marqueurs expirés (> 60 s) disparus sans prolongation artificielle.
- **P5 :** Mode avion `15 s` -> retour 4G : bandeau dégradé puis reconnexion auto + réconciliation REST `<= 5 s` sans doublon de sockets.
- **P6 :** Révocation d'un invité (arrêt immédiat GPS, suppression JWT, disparition du marqueur chez les autres) puis clôture `/finish` (écran de fin sans faux « En direct » ni bandeau hors-ligne, zéro boucle de reconnexion).
- **P7 :** Non-régression `/delete-account` et `/photo-capture` hors application mobile.

---

## 7. Temps agent réellement consommé

- **Lot initial `WEB-PILOT-001` (4 déc. 2026) :** `14 min 28 s` (`18:40:51Z -> 18:55:19Z`).
- **Passe de correction `WEB-PILOT-001-C1` (11 déc. 2026) :** `~14 min` (`09:02:09Z -> ~09:16:00Z`).
- **Passe de correction `WEB-PILOT-001-C2` (11 déc. 2026) :** `~19 min` (`10:29:04Z -> ~10:48:00Z` ; métrique tokens non exposée par l'environnement runtime).
- **Passe de correction `WEB-PILOT-001-C3` (12 déc. 2026) :** `~18 min` (`10:03:46Z -> ~10:22Z`).
- **Cumul total agent :** `~65 min (~1,09 h)`.
- **Estimation temps humain restant :** `3 à 5 h` (relecture PR #6, activation `tailscale serve` + staging, recette physique G0 + P1–P7 sur iPhone et Android).

- **Correctif C4 (12 décembre 2026)** `~13 min` jusqu’à validation locale, hors attente de la CI distante.
