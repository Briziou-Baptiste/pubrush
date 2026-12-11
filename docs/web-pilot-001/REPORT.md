# PubRush — WEB-PILOT-001 (Rapport d'implémentation & correctifs C1 / C2 — Lot 1)

**Date :** 11 décembre 2026 *(implémentation initiale le 4 décembre 2026, correctifs C1 et C2 PR #6 le 11 décembre 2026)*  
**Branche :** `feature/web-pilot-001` (créée depuis `origin/main` = `4d2c62cf995d1f8a01951b15782c442cb9cc7484`)  
**PR :** https://github.com/Briziou-Baptiste/pubrush/pull/6  
**Verdict :** `READY_FOR_REVIEW` *(les 5 blocages résiduels C2 identifiés sur `966900d` ainsi que les blocages C1 et l'échec CI #90 sont corrigés et démontrés par tests comportementaux — dont moteur Leaflet 1.9.4 réel — et par recette HTTPS/WSS locale privée avec masquage JWT proxy + uvicorn ; la recette physique iPhone Safari + Chrome Android + Gate 0 Expo Go n'a pas encore été exécutée — ne pas fusionner ni déployer avant nouvelle revue et recette physique)*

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
| C2-5 | **Expiration GPS non conservatrice** : délai de transport et incertitude d'horloge ignorés lorsque `age_seconds` était présent, horloge retardée bornée à `0`, et purge cliente décalée jusqu'à 10 s | **P2** | `computeFriendReceivedAt()` combine de façon conservatrice `age_seconds`, le délai de transport mesuré via `nowMs - Date.parse(updated_at)`, la détection de décalage futur (`updated_at > nowMs`) et une marge de sécurité `GPS_EXPIRATION_SAFETY_MARGIN_MS = 2_000 ms` (sans jamais prolonger le TTL de 60 s). `page.tsx` ajoute un timer d'échéance exacte (`getNextFriendExpiryDelayMs`) pour purger les marqueurs à leur deadline réelle sans attendre le tick 10 s. Côté backend (`manager.py`/`ws.py`), `age_seconds` est arrondi au dixième supérieur (`math.ceil`) avec exclusion stricte `< 60.0 s`. | `web/tests/join-page.test.cjs` · `[Codex C2 P2 #5]` : **FAIL** sur `966900d` (snapshot 55 s + 6 s de transit accepté au lieu d'expiré), **PASS** après correction (rejet immédiat, décalages d'horloge conservateurs, purge exacte en `< 350 ms` sans délai 10 s) ; `backend/tests/test_web_pilot_mixed.py` PASS. |

---

## 2. Liste des fichiers créés et modifiés sur `feature/web-pilot-001`

### Commit CI dédié
- `.github/workflows/deploy.yml` — `python-version: '3.9'` -> `'3.11'` (1 ligne).

### Pilote web & durcissements C1 / C2
- `web/src/lib/barathon/http.ts` — Primitif HTTP `fetchJsonWithTimeout` maintenant le timeout 8 s jusqu'à la consommation complète du corps JSON (2xx & erreurs).
- `web/src/lib/barathon/types.ts` — Contrat API/WSS, `computeRouteTileBounds`, `isStepEventConsistentLocally`, `computeFriendReceivedAt` conservateur (transport + incertitude d'horloge + marge `2 s`, TTL max 60 s), `getNextFriendExpiryDelayMs`, plafond GPS strict `5 s` / `15 s` / `10 m`, assainissement session RGPD.
- `web/src/lib/barathon/wsClient.ts` — Client WebSocket résilient (singleton, arrêt immédiat avant REST sur `1000`/`1008`/`1006`, single-flight recovery, préservation `CONNECTING`, `handshakeTimeoutMs`, `reconcileTimeoutMs`, heartbeat `15 s / 10 s`, backoff+jitter `1 s -> 15 s`).
- `web/src/lib/barathon/useGuestGeolocation.ts` — Hook GPS opt-in conditionné à `wsConnected`, garde générationnelle anti-callbacks tardifs, zéro persistance.
- `web/src/components/barathon/GuestBarathonMap.tsx` — Carte Leaflet client-only strictement bornée au périmètre des étapes (`autoPanOnFocus: false`, `Popup { autoPan: false, keepInView: false }`, cercle de précision non interactif, zéro requête de tuiles guidée par le GPS personnel/amis) + fallback liste.
- `web/src/app/join/page.tsx` — Saisie de code d'invitation.
- `web/src/app/join/[code]/page.tsx` — Compagnon invité live avec époque de session synchrone (`sessionEpochRef`, `revokedRef`, `roleAbortRef`), rattrapage garanti post-reconnexion (`needsCatchupReconcileRef`, `hasOpenedWsOnceRef`), timeout REST 8 s corps inclus, purge GPS à échéance exacte et budget Traefik 30 invités.
- `web/next.config.ts` — `Referrer-Policy: no-referrer` et `Cache-Control: no-store` sur `/join`, `/join/:path*` et `/photo-capture`.
- `web/tests/join-page.test.cjs` — 22 tests comportementaux automatisés (17 C1 + 5 C2 dont moteur Leaflet 1.9.4 réel).
- `backend/app/api/routes/barathons.py` — Diffusion `FRIEND_LOCATION_EXPIRED` à la révocation `DELETE /{id}/participants/{user_id}`.
- `backend/app/websocket/manager.py` & `backend/app/api/routes/ws.py` — Ajout additif rétrocompatible mobile `age_seconds` (arrondi supérieur conservateur, `< 60.0 s`) et `updated_at` aligné sur le timestamp stocké.
- `backend/app/core/logging_filter.py` — Correction compatibilité `uvicorn.logging.AccessFormatter` (5-tuple) + masquage `token=`/`token%3D`/`Bearer`.
- `backend/tests/test_web_pilot_mixed.py` — 4 tests d'intégration mixte (GPS, étapes, expiration stricte 60 s, révocation, isolation, RBAC, Photo Mystère, `age_seconds`, redaction uvicorn).
- `docs/web-pilot-001/private-recette-proxy.mjs` — Reverse-proxy HTTPS/WSS privé de recette (ACL réseaux privés/Tailnet uniquement, rejet 403 des IP publiques, masquage JWT `token=[REDACTED]` / `Bearer [REDACTED]` dans tous les journaux proxy).
- `docs/web-pilot-001/REPORT.md` — Présent rapport.

### Périmètres explicitement préservés (0 modification)
- `mobile/` (code, configuration `@pubrush-tester/mobile`, tests locaux dont `mobile/tests/timer-reconnect.test.cjs` intact dans le workspace principal : SHA-256 `1b72899d...c5284d3`).
- `pubrush-k8s/` (aucune mutation K8s ni manifeste multipod appliqué).
- `web/Dockerfile` (`USER nextjs` UID 1001 et `standalone` intacts).
- `/delete-account`, `/photo-capture`, `/admin`, `/login`, `/profile`, `/`.

---

## 3. Résultats des validations locales et recette isolée HTTPS/WSS

| Contrôle | Commande | Résultat |
|---|---|---|
| Tests web (C1 + 5 C2 comportementaux + vrai moteur Leaflet 1.9.4) | `cd web && node --test tests/join-page.test.cjs` | **PASS — 22/22** |
| TypeScript web | `cd web && npx tsc --noEmit` | **PASS — 0 erreur** |
| Build Next.js standalone | `cd web && npm run build` | **PASS — 16/16 pages**, `.next/standalone/server.js` |
| Tests backend complets (incl. Photo Mystère, mixte, expiration 60 s, logs uvicorn) | `cd backend && PYTHONPATH=. .venv/bin/pytest` | **PASS — 200 passed, 1 skipped** |
| Tests scripts Monopod *(preuve C1 réutilisée — 0 modification `pubrush-k8s/`)* | `python -m unittest discover -s pubrush-k8s/monopod/tests -v` | **PASS — 26/26 OK (C1)** |
| TypeScript mobile | `cd mobile && npx tsc --noEmit` | **PASS — 0 erreur** |
| Recette locale privée HTTPS/WSS + proxy redacting + Next.js standalone + capture journaux proxy & uvicorn (jeton synthétique) | `docs/web-pilot-001/private-recette-proxy.mjs` TLS devant FastAPI/uvicorn SQLite éphémère + Next.js standalone (`server.js`), zéro exposition internet, zéro prod | **PASS (`PRIVATE_HTTPS_WSS_PROXY_AND_UVICORN_JWT_REDACTION_PASS`)** : `/join` (`200`, `no-store`, `no-referrer`), ACL IP privée/Tailnet (`8.8.8.8` -> rejeté `403`, `100.88.12.34` -> autorisé), REST HTTPS `Bearer <JWT_SYNTHETIQUE>` et WSS `token=<JWT_SYNTHETIQUE>` + `token%3D<JWT_SYNTHETIQUE>` : **0 fuite JWT dans les journaux proxy ET uvicorn**, présence vérifiée de `Bearer [REDACTED]` et `token=[REDACTED]` + `0 ValueError`. *(Scénarios fonctionnels E2E C1 réutilisés : `PING/PONG`, GPS bidirectionnel, révocation, étapes, clôture.)* |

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
   # Vérifier l'URL privée HTTPS Let's Encrypt du Mac : https://<mac>.<tailnet>.ts.net
   # NE JAMAIS activer `tailscale funnel` (la cible doit rester 100 % privée au Tailnet).
   ```
3. **Construire et démarrer le serveur Next.js standalone sur la même origine privée HTTPS :**
   ```bash
   cd web
   NEXT_PUBLIC_API_URL="https://<mac>.<tailnet>.ts.net" npm run build
   cp -R public .next/standalone/public
   cp -R .next/static .next/standalone/.next/static
   PORT=3001 HOSTNAME=127.0.0.1 node .next/standalone/server.js
   ```
4. **Démarrer le reverse-proxy privé redacting (ACL loopback/Tailnet + masquage JWT sur tous les logs HTTP/WSS) :**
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
   ```
   *(Alternative uniquement si Tailscale indisponible : Cloudflare Tunnel **nommé** protégé par une politique **Cloudflare Access Zero Trust** limitant l'accès aux emails des testeurs, avec `--loglevel warn`, pointé vers `http://127.0.0.1:18443`. **Ne jamais utiliser `*.trycloudflare.com` sans authentification.**)*
6. **Mettre à jour `backend/.env.staging` et recréer le conteneur staging** *(un simple `restart` ne recharge pas `env_file` !)* :
   - Définir `ALLOWED_ORIGINS=https://<mac>.<tailnet>.ts.net`
   - Pour tester Photo Mystère en recette : définir `PHOTO_MYSTERY_ENABLED=true`, `PHOTO_MYSTERY_ALLOWLIST=<comptes-test-dedies>`, et pointer l'URL web de capture sur `https://<mac>.<tailnet>.ts.net/photo-capture`.
   - Recréer le conteneur backend staging :
     ```bash
     docker compose -p pubrush-photo-staging -f pubrush-k8s/staging/docker-compose.staging.yml up -d --force-recreate backend-photo
     ```
   - **Vérifier le masquage JWT avant la recette avec un jeton synthétique :**
     ```bash
     curl -sk -H "Authorization: Bearer SYNTHETIC_TEST_JWT" https://<mac>.<tailnet>.ts.net/barathons/999 >/dev/null
     grep -F "SYNTHETIC_TEST_JWT" /tmp/pubrush-recette-proxy.log || echo "OK: 0 fuite proxy"
     docker logs pubrush-photo-staging-backend 2>&1 | grep -F "SYNTHETIC_TEST_JWT" || echo "OK: 0 fuite uvicorn"
     ```
7. **Client organisateur pour les scénarios mixtes (P1–P7) :**
   - **Gate 0 (distribution EAS existante)** s'exécute **séparément** sur la preview déjà publiée de `@pubrush-tester/mobile` (groupes iOS `e8e67ef8-...` et Android `497d829e-...`, sans Metro ni Mac allumé, vers `api.pubrush.com` en lecture/accueil).
   - **Scénarios mixtes (P1–P7)** : lancer le bundle organisateur pointé sur `EXPO_PUBLIC_API_URL=https://<mac>.<tailnet>.ts.net` (et `EXPO_PUBLIC_WEB_URL=https://<mac>.<tailnet>.ts.net/photo-capture` pour Photo Mystère) avec des comptes de test dédiés afin de ne jamais écrire en production.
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
- **Cumul total agent :** `~47 min (~0,78 h)`.
- **Estimation temps humain restant :** `3 à 5 h` (relecture PR #6, activation `tailscale serve` + staging, recette physique G0 + P1–P7 sur iPhone et Android).
