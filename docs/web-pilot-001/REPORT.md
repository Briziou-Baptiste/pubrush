# PubRush — WEB-PILOT-001 (Rapport d'implémentation & correctifs C1 — Lot 1)

**Date :** 11 décembre 2026 *(implémentation initiale le 4 décembre 2026, correctifs C1 PR #6 le 11 décembre 2026)*  
**Branche :** `feature/web-pilot-001` (créée depuis `origin/main` = `4d2c62cf995d1f8a01951b15782c442cb9cc7484`)  
**PR :** https://github.com/Briziou-Baptiste/pubrush/pull/6  
**Verdict :** `READY_FOR_CODEX_REVIEW` *(tous les blocages P1/P2 et l'échec CI #90 de la PR #6 sont corrigés et vérifiés par tests automatisés + recette locale HTTPS/WSS ; recette physique iPhone Safari + Chrome Android + Gate 0 Expo Go non encore exécutée — ne pas fusionner ni déployer avant nouvelle revue et recette physique)*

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

## 2. Liste des fichiers créés et modifiés sur `feature/web-pilot-001`

### Commit CI dédié
- `.github/workflows/deploy.yml` — `python-version: '3.9'` -> `'3.11'` (1 ligne).

### Pilote web & durcissements C1
- `web/src/lib/barathon/types.ts` — Contrat API/WSS, `computeRouteTileBounds`, `computeFriendReceivedAt`, plafond GPS strict `5 s` / `15 s` / `10 m`, assainissement session RGPD.
- `web/src/lib/barathon/wsClient.ts` — Client WebSocket résilient (singleton, arrêt immédiat avant REST sur `1000`/`1008`/`1006`, single-flight recovery, préservation `CONNECTING`, `handshakeTimeoutMs`, `reconcileTimeoutMs`, heartbeat `15 s / 10 s`, backoff+jitter `1 s -> 15 s`).
- `web/src/lib/barathon/useGuestGeolocation.ts` — Hook GPS opt-in conditionné à `wsConnected`, garde générationnelle anti-callbacks tardifs, zéro persistance.
- `web/src/components/barathon/GuestBarathonMap.tsx` — Carte Leaflet client-only strictement bornée au périmètre des étapes (zéro requête de tuiles guidée par le GPS personnel/amis) + fallback liste.
- `web/src/app/join/page.tsx` — Saisie de code d'invitation.
- `web/src/app/join/[code]/page.tsx` — Compagnon invité live avec états terminaux irréversibles, contexte `(code, session, connectionGen, stateVersion)`, mutualisation REST, fraîcheur réelle et budget Traefik 30 invités.
- `web/next.config.ts` — `Referrer-Policy: no-referrer` et `Cache-Control: no-store` sur `/join`, `/join/:path*` et `/photo-capture`.
- `web/tests/join-page.test.cjs` — 17 tests automatisés (dont les 6 reproductions Codex et cas adverses).
- `backend/app/api/routes/barathons.py` — Diffusion `FRIEND_LOCATION_EXPIRED` à la révocation `DELETE /{id}/participants/{user_id}`.
- `backend/app/websocket/manager.py` & `backend/app/api/routes/ws.py` — Ajout additif rétrocompatible mobile `age_seconds` et `updated_at` sur les payloads de localisation.
- `backend/app/core/logging_filter.py` — Correction compatibilité `uvicorn.logging.AccessFormatter` (5-tuple) + masquage `token=`/`token%3D`/`Bearer`.
- `backend/tests/test_web_pilot_mixed.py` — 4 tests d'intégration mixte (GPS, étapes, expiration, révocation, isolation, RBAC, Photo Mystère, `age_seconds`, redaction uvicorn).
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
| Tests web (unitaires + Codex P1/P2 + DOM) | `cd web && node --test tests/join-page.test.cjs` | **PASS — 17/17** |
| TypeScript web | `cd web && npx tsc --noEmit` | **PASS — 0 erreur** |
| Build Next.js standalone | `cd web && npm run build` | **PASS — 16/16 pages**, `.next/standalone/server.js` |
| Tests backend complets (incl. Photo Mystère, mixte, logs uvicorn) | `cd backend && PYTHONPATH=. .venv/bin/pytest` | **PASS — 200 passed, 1 skipped** |
| Tests scripts Monopod | `python -m unittest discover -s pubrush-k8s/monopod/tests -v` | **PASS — 26/26 OK** |
| TypeScript mobile | `cd mobile && npx tsc --noEmit` | **PASS — 0 erreur** |
| Recette locale isolée HTTPS/WSS + Next.js standalone + capture logs uvicorn | Backend FastAPI TLS/WSS sur SQLite éphémère + Next.js standalone (`server.js`), zéro prod | **PASS** : `/join`, `/join/DEMO123`, `/photo-capture`, `/delete-account` (`200`), en-têtes `no-store` + `no-referrer`, CORS, `PING/PONG`, GPS bidirectionnel, révocation `FRIEND_LOCATION_EXPIRED`, `BARATHON_NEXT_STEP`, `BARATHON_STOPPED`, **0 fuite JWT et 0 `ValueError` dans les logs réels uvicorn**. |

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
3. **Journaux reverse-proxy / tunnel tiers en recette :** les tunnels éphémères (`cloudflared`, `ngrok`, reverse-proxies) peuvent journaliser les query strings (`?token=...`) si leur niveau de log HTTP est verbeux -> **la recette doit rester privée, à accès restreint, avec comptes de test dédiés et logs HTTP de tunnel désactivés/non conservés**.
4. **Durcissements pré-ouverture publique :** `WEB-SECURITY-001` et la mise à jour Next.js restent des prérequis avant exposition publique large.

---

## 6. Instructions de recette physique actualisées (privée, isolée, 0 impact production)

### A. Préparer la cible HTTPS/WSS isolée (accès restreint & comptes de test dédiés)
1. **Démarrer le backend staging isolé :**
   ```bash
   ./pubrush-k8s/staging/staging.sh start
   ```
   *(API locale `127.0.0.1:18000`, PostgreSQL dédié `127.0.0.1:15432` — zéro lien avec `api.pubrush.com` ou K3s prod.)*
2. **Exposer l'API en HTTPS/WSS temporaire** (sans journaliser les query strings, accès restreint aux testeurs) :
   ```bash
   cloudflared tunnel --loglevel warn --url http://127.0.0.1:18000
   # Exemple : https://<api-recette>.trycloudflare.com
   ```
3. **Construire et démarrer le serveur Next.js standalone avec ses assets statiques (`public` et `.next/static`) :**
   ```bash
   cd web
   NEXT_PUBLIC_API_URL="https://<api-recette>.trycloudflare.com" npm run build
   cp -R public .next/standalone/public
   cp -R .next/static .next/standalone/.next/static
   PORT=3001 HOSTNAME=127.0.0.1 node .next/standalone/server.js
   ```
4. **Exposer le web de recette en HTTPS :**
   ```bash
   cloudflared tunnel --loglevel warn --url http://127.0.0.1:3001
   # Exemple : https://<web-recette>.trycloudflare.com
   ```
5. **Mettre à jour `backend/.env.staging` et recréer le conteneur staging** *(un simple `restart` ne recharge pas `env_file` !)* :
   - Définir `ALLOWED_ORIGINS=https://<web-recette>.trycloudflare.com`
   - Pour tester Photo Mystère en recette : définir `PHOTO_MYSTERY_ENABLED=true`, `PHOTO_MYSTERY_ALLOWLIST=<comptes-test-dedies>`, et pointer l'URL web de capture sur `https://<web-recette>.trycloudflare.com/photo-capture`.
   - Recréer le conteneur backend staging :
     ```bash
     docker compose -p pubrush-photo-staging -f pubrush-k8s/staging/docker-compose.staging.yml up -d --force-recreate backend-photo
     ```
   - Vérifier les journaux du conteneur (`docker logs pubrush-photo-staging-backend`) : confirmer la présence de `token=[REDACTED]` et **l'absence totale de JWT en clair**.
6. **Client organisateur pour les scénarios mixtes (P1–P7) :**
   - **Gate 0 (distribution EAS existante)** s'exécute **séparément** sur la preview déjà publiée de `@pubrush-tester/mobile` (groupes iOS `e8e67ef8-...` et Android `497d829e-...`, sans Metro ni Mac allumé, vers `api.pubrush.com` en lecture/accueil).
   - **Scénarios mixtes (P1–P7)** : lancer le bundle organisateur pointé sur `EXPO_PUBLIC_API_URL=https://<api-recette>.trycloudflare.com` (et `EXPO_PUBLIC_WEB_URL=https://<web-recette>.trycloudflare.com/photo-capture` pour Photo Mystère) avec des comptes de test dédiés afin de ne jamais écrire en production.
7. **Nettoyage en fin de recette :** couper les tunnels et exécuter `./pubrush-k8s/staging/staging.sh destroy`.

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
- **Cumul total agent :** `~28 min (~0,47 h)`.
- **Estimation temps humain restant :** `3 à 5 h` (relecture Codex / propriétaire PR #6, montage tunnel recette isolée, recette physique G0 + P1–P7 sur iPhone et Android).
