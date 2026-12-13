# PubRush — PRODUCT-ROADMAP-001 : Diagnostic Produit, Benchmark & Feuille de Route

**Date :** 13 décembre 2026 *(mise à jour post-arbitrage propriétaire)*  
**Périmètre :** Étude stratégique, produit, UX/UI, architecture et marché (aucune modification applicative, SQL, installation de dépendance, accès aux données de production ou déploiement).  
**Statut des travaux & identifiants :**
- **Validé / En production (`origin/main` `4d2c62c`) :** `P0-1` à `P0-4`, `BUGFIX-018`, `UX-019`, `WEB-FEASIBILITY-001`, `WEB-QUALIFICATION-001`.
- **En cours :** `P0-5` (recette téléphones réels), `WEB-PILOT-001` (PR #6 `feature/web-pilot-001`, Draft `READY_FOR_REVIEW`), `fix/chrono-stable` (diff local `mobile/tests/timer-reconnect.test.cjs` préservé).
- **Codé mais OFF en prod :** `PHOTO-001`.
- **Proposé (présente roadmap) :** `OPS-K8S-CI-001`, `OPS-PERF-MEASURE-001`, `SEC-WEB-AUTH-001`, `MOB-NAV-FIX-001`, `CHRONO-SYNC-001`, `INVITE-CONTROL-001`, `UX-NIGHT-NAV-001`, etc.

---

## Synthèse exécutive & Arbitrages Propriétaire

**PubRush** dispose déjà d'un socle technique solide (API FastAPI, PostgreSQL 15, WebSockets temps réel, application mobile Expo SDK 58 complète, back-office web Next.js 16, module `PartnerEvent` pré-câblé) et d'un actif différenciant rare : **une confidentialité GPS stricte vérifiable** (zéro persistance GPS en base de données, positions éphémères en RAM pendant 60 s uniquement lorsque le barathon est `started`) couplée à un **parcours invité web sans installation d'application** (`/join/[code]`, PR #6 `WEB-PILOT-001`).

**Arbitrages propriétaire retenus (13 décembre 2026) :**
1. **Priorité absolue avant ouverture publique :** finaliser la recette physique de `WEB-PILOT-001` (PR #6), livrer le chronomètre serveur persistant (`CHRONO-SYNC-001`), instaurer le contrôle des invitations avec délégation `co_host` (`INVITE-CONTROL-001`), et sécuriser l'infrastructure/auth via des tâches `OPS` indépendantes.
2. **Trois modes d'invitation configurables :**
   - **`manual_approval` (approbation manuelle — mode par défaut)** : salle d'attente avec validation 1-tap par le créateur ou un `co_host`, protégeant par défaut la liste des bars, les dépenses et les positions GPS contre toute fuite de lien.
   - **`open_code` (accès libre par code/QR)** : entrée immédiate pour les groupes ouverts de confiance.
   - **`closed` (invitations fermées)** : verrouillage complet empêchant toute nouvelle entrée.
3. **Délégation sécurisée via `co_host` :** exploiter `BarathonParticipant.role = 'co_host'` déjà présent en base pour déléguer l'approbation des invités et le pilotage courant sans exposer les actions destructives.
4. **Approche mesurée pour `OPS-FOUNDATION` :** découper le socle opérationnel en tâches indépendantes (`OPS-K8S-CI-001`, `OPS-PERF-MEASURE-001`, `SEC-WEB-AUTH-001`, `MOB-NAV-FIX-001`) et **mesurer les goulots de performance réels** (SQL `ws.py`, broadcast `WSManager`, rate-limit Traefik) avant d'optimiser prématurément.
5. **Report de `PMTiles` :** valider d'abord le fond cartographique actuel (bornage `maxBounds` + `no-referrer` de la PR #6) en recette physique avant d'investir dans l'auto-hébergement `PMTiles`.
6. **Séquencement produit suivant :** Mode soirée/accessibilité/navigation → Organisateur web → PWA → Rattrapage express & Statuts → Dépenses web → Photo Mystère web → Pings/votes → Souvenirs.
7. **Backlog long terme :** conserver les pistes **BDE/Festival (`PartnerEvent` avancé)** et la **monétisation** en backlog long terme.

---

## 1. Inventaire fonctionnel Mobile / Web & Matrice de maturité

### 1.1 Matrice des fonctionnalités réelles et statut de validation

*Légende des statuts : **En production** = déployé et actif sur `api.pubrush.com` / `pubrush.com` / EAS `preview` Build #89 (`4d2c62c`) ; **En dev (PR #6)** = sur la branche `feature/web-pilot-001`, non fusionné ; **Validé localement** = tests unitaires/intégration/recette locale passés ; **Testé physiquement** = validé sur smartphones réels iOS/Android ; **OFF en prod** = codé mais désactivé par configuration.*

| Domaine | Mobile (`origin/main` `4d2c62c`) | Web (`origin/main` `4d2c62c`) | PR #6 (`feature/web-pilot-001`) | État réel vérifié |
| :--- | :--- | :--- | :--- | :--- |
| **Compte & Auth** | `login`, `register`, `forgot-password`, `reset-password`, `profile`, `profile-details` (JWT SecureStore) | `/login`, `/profile`, `/delete-account` (Bearer JWT en `localStorage`, suppression autonome `DELETE /me`) | Inchangé (`localStorage` invité conservé par code) | **En production** (régression mineure de pile `RegisterScreen` → `[login, home]` non bloquante) |
| **Conformité Stores & Légal** | Lien vers suppression compte, localisation premier plan uniquement | `/cgu`, `/legal`, `/privacy`, `/delete-account` | Inchangé | **En production** ; **Validé localement & sondé prod** (`HEAD /delete-account` = 200) |
| **Création & Planification** | `create-barathon`, `create-barathon-map`, `create-barathon-recap`, `planned`, `start-barathon-roles` (auto-génération `/bars/nearby` & `/bars/search`, réorganisation, rôles festifs) | Absent | Absent | **En production** (mobile uniquement ; `co_host` présent en SQL mais non exposé) |
| **Invitation & Entrée Invité** | `InviteFriendsModal` (QR + `join_code` + partage lien `https://pubrush.com/join/...`) ; **pas d'écran mobile `join/[code]`** malgré schéma `pubrush://join/` | `/join/[code]` basique : aperçu, pseudo `POST /join-guest`, liste liens Google Maps, 1 WS sans reconnexion ni émission GPS | `/join` (saisie code) + `/join/[code]` complet : `wsClient.ts` (single-flight, backoff jitter, heartbeat `PING`/`PONG`, lock terminal, `AbortController`, `stateVersion`), redirection mobile/web | **Mobile :** En production<br>**Web amélioré :** En dev (PR #6) — **Validé localement + recette HTTPS/WSS locale** ; **Test physique P1–P7 en attente** |
| **Carte & GPS Temps Réel** | `ActiveBarathonScreen`, `ActiveBarathonMap` (`react-native-maps`), GPS premier plan, hystérésis 50 m, mode sous-sol + file `offlineSync`, `/ws/barathons/{id}` | Pas de carte sur `/join/[code]`, fusion défectueuse de `FRIENDS_LOCATIONS_SNAPSHOT`, pas de `FRIEND_LOCATION_EXPIRED` | `GuestBarathonMap.tsx` (`maplibre-gl` 6.22), `useGuestGeolocation.ts` (opt-in, `visibilityState`, throttling, TTL monotone), tuiles bornées aux étapes publiques (`maxBounds`), `FRIEND_LOCATION_EXPIRED` sur kick | **Mobile :** En production<br>**Web :** En dev (PR #6) — **Validé localement** ; test physique 4G/verrouillage en attente |
| **Pilotage Soirée & Chrono** | `ActiveBarathonHeader` & `BottomPanel` : arrivée, chrono **local** (non persisté serveur), étape suivante, ajout/remplacement bar, arrêt/fin | Lecture seule de l'étape sur `/join/[code]` (sans rafraîchissement des `stops` sur WS avant PR #6) | Mise à jour immédiate des `stops` sur WS (`NEXT_STEP`, `STOP_REPLACED`, `STOP_ADDED`) ; aucun chrono affiché ni pilotage hôte | **Mobile :** En production<br>**PR #6 :** Validé localement (chrono serveur et hôte web absents) |
| **Dépenses de Groupe** | `barathon-expenses`, `expenses`, `barathon-stop-summary` (`BarathonExpense`, `is_refund`, soldes) ; sans édition/suppression ni WS live | Absent | Absent | **En production** (mobile uniquement, lecture réservée aux rôles autorisés) |
| **Photo Mystère (`PHOTO-001`)** | `PhotoMysteryModal`, services & reducers complets (`photoMysteryService.ts`) | `/photo-capture` (caméra/fichier, crop JPEG, capacité courte en RAM) | Inchangé | **OFF en prod** (`PHOTO_MYSTERY_ENABLED=false`, `PHOTO_MYSTERY_ALLOWLIST=""`, volume RAM 32 MiB) |
| **Historique & Favoris** | `past`, `barathon-details`, `saved-barathons` (réutilisation parcours) | Absent | Absent | **En production** (mobile uniquement) |
| **Événements Partenaires & Admin** | `events`, `partner-event-map` (tickets QR, spots `bar`/`security`/`water`/`first_aid`, filtres carte) | `/admin`, `/admin/users`, `/admin/events` (stats, tickets QR, filtres, éditeur spots Leaflet) | Inchangé | **En production** (mobile participants + web admin) |
| **PWA & Notifications** | Notifications locales planifiées (`expo-notifications` : T-5 min / overtime), pas de push serveur | Aucun `manifest.webmanifest`, aucun Service Worker, aucun Web Push | Inchangé (`Cache-Control: no-store`, `Referrer-Policy: no-referrer` sur `/join/*`) | **Mobile :** Local uniquement<br>**Web :** Absent |
| **Infra, K8s & CI/CD** | EAS Preview (`@pubrush-tester/mobile` Build #89 iOS/Android) | Docker Next.js standalone UID 1001, 2 réplicas K3s | `private-recette-proxy.mjs` (Tailscale), `logging_filter.py` (redaction JWT uvicorn) | **Prod K3s :** Backend **Monopod 1/1** (`Recreate`), Postgres 15 1/1, Traefik 100 req/min/IP, 0 staging K8s ; **CI GitHub** pytest sous Python 3.9 + EAS preview uniquement |

### 1.2 État des validations et travaux en cours préservés
- **Suites vérifiées (références projet) :** Backend `pytest` (`196 passed, 1 skipped` sur `4d2c62c`, puis tests mixtes `test_web_pilot_mixed.py` ajoutés dans PR #6) ; Mobile `tsc --noEmit` 0 erreur (`149/150` tests Node 24, échec connu sur `ux-nav-001.test.cjs` lié au mock `@expo/vector-icons` et à `RegisterScreen`) ; Web `tsc --noEmit` 0 erreur et `join-page.test.cjs` enrichi dans PR #6.
- **Tests physiques :** **Gate 0 Expo Go à froid** (iPhone & Android sans Metro/Mac) et **scénarios mixtes P1–P7** de la PR #6 restent **à exécuter physiquement** avant toute fusion/mise en production.
- **Travaux locaux préservés :** `fix/chrono-stable` (`mobile/tests/timer-reconnect.test.cjs`), worktrees de travail existants (`pubrush-lot4`, `pubrush-main-protection`, etc.) et documentation `docs/BACKLOG.md` intacts.

---

## 2. Analyse des écarts, fonctionnalités inexploitées & capital réutilisable

### 2.1 Écarts fonctionnels et ergonomiques Mobile vs Web

| Dimension | Mobile actuel (`origin/main`) | Web actuel (`origin/main` + PR #6) | Impact utilisateur |
| :--- | :--- | :--- | :--- |
| **Parcours organisateur** | Complet (création, auto-génération, rôles, pilotage live, ajout/remplacement, clôture) | **Inexistant** (uniquement invité lecture seule + `/admin`) | Impossible d'organiser sur PC avant la soirée ou de relayer sur mobile-web |
| **Thème & lisibilité nuit** | **Thème clair forcé** (`#FFFFFF`, `#F3F4F6`) → éblouissement nocturne + surconsommation OLED | **Thème sombre OLED** (`#020617` / `#0F172A`, accent `#F59E0B`) dès la PR #6 | Rupture visuelle entre clients + fatigue oculaire sur mobile |
| **Ergonomie 1-main & WCAG** | `ActiveBarathonHeader` charge 6 actions dans la zone morte du haut (`~30–34 pt`, sous 44 pt) ; chrono `#22C55E`/`#F59E0B` sur blanc (`2,28:1` / `2,15:1` — échec WCAG AA) ; carte comprimée à **25–35 %** de l'écran | Boutons `min-h-[44px]`/`48px` et bandeau `aria-live` propres, mais page longue sans barre sticky « Itinéraire » ni chrono | Fautes de frappe en marchant la nuit, illisibilité au premier coup d'œil |
| **Navigation piétonne** | Verrouillée sur Google Maps (`À pied · Maps ↗`) | Verrouillée sur Google Maps (`getExternalDirectionsUrl`) | Frustration des utilisateurs iOS (Apple Plans) et absence d'orientation rapide |
| **Dépenses & Historique** | Dépenses, soldes, favoris, historique complets | Absents | Invités web aveugles sur les tournées et impossible de revoir leur soirée |
| **Installation & Offline** | App Expo native + `offlineSync.service.ts` (SecureStore) | Pas de manifeste PWA ni Service Worker (pas de coque hors-ligne) | Retour d'onglet perdu en sous-sol et aucune icône écran d'accueil |

### 2.2 Fonctionnalités partiellement implémentées ou inexploitées

1. **`BarathonStop.entered_at` et `left_at` (`backend/app/models.py:196-204`) :** colonnes déjà présentes en PostgreSQL et exposées dans les réponses JSON (`barathons.py:1063, 1182`), mais **jamais écrites** par l'API. Conséquence : le chronomètre de bar reste local à chaque téléphone mobile et absent sur le web.
2. **`BarathonParticipant.role = 'co_host'` (`backend/app/models.py:130`) :** contrainte SQL déjà en place, mais aucune route ni UI ne permet au créateur de nommer un co-organisateur.
3. **`PHOTO-001` (`photo_models.py`, `photo_mystery.py`, `/photo-capture`) :** architecture complète avec chiffrement AES-GCM en RAM (`32 MiB`), quotas et purge, mais **éteinte en production** et dépourvue de jeu côté `/join/[code]` ainsi que de score cumulé par soirée.
4. **`PartnerEventSpot` types `security`, `water`, `first_aid` (`backend/app/models.py:431`) :** déjà supportés côté DB, admin Leaflet et carte événement mobile, mais non reliés à un parcours de fin de soirée / prévention (« Retour en sécurité »).
5. **`BarathonExpense` (`backend/app/models.py:264-288`) :** pas d'édition ni suppression (`PATCH`/`DELETE`), pas de diffusion WebSocket temps réel, masquée aux participants n'ayant pas le rôle dédié, absente du web.
6. **`SavedBarathon` (`backend/app/models.py:290-326`) :** sauvegardes strictement privées ; aucun mécanisme de partage par lien/template entre amis ou BDE.
7. **Deep link `pubrush://join/` & `RegisterScreen` :** le web propose `pubrush://join/`, mais **aucun écran mobile `join/[code]` n'existe** ; `RegisterScreen.tsx:38` laisse `[login, home]` dans la pile de navigation (`ux-nav-001.test.cjs` en échec partiel).
8. **File hors-ligne mobile (`offlineSync.service.ts`) :** rejoue `ADVANCE_STEP`, `COMPLETE_STOP`, `STOP_BARATHON` sans en-tête `Idempotency-Key` côté serveur (risque d'avance double étape en sortie de sous-sol).

### 2.3 Capital technique et métier directement réutilisable

- **API REST/WSS backend (~90 % réutilisable pour le web organisateur) :** création, recherche bars (`/bars/search`, `/bars/nearby`), cycle complet (`start`, `next-step`, `replace`, `add`, `stop`, `finish`), rôles, dépenses, `PartnerEvent`, `Idempotency-Key` déjà implémenté dans `photo_mystery.py:75`.
- **Socle Web Temps Réel (PR #6) :** `BarathonWsClient` (`wsClient.ts`) avec gestion single-flight, backoff jitter, `ServerClockCalibration`, verrou terminal et `AbortController` ; `GuestBarathonMap.tsx` (`maplibre-gl` avec bornage des tuiles) ; `useGuestGeolocation.ts` (opt-in + visibilité + zéro stockage).
- **Module `PartnerEvent` :** modèles, tickets QR, filtres carte, spots sécurité/eau/secours et interface `/admin/events` prêts pour packaging BDE/festivals.

### 2.4 Rappel des éléments déjà inscrits dans `docs/BACKLOG.md` (à intégrer sans ré-auditer)
Le backlog existant prévoit déjà : **(P0-5)** recette physique sur téléphones réels ; **(P0 bis)** EAS Build & credentials Apple/Google pour soumission stores (`docs/store/RELEASE_CHECKLIST.md`) ; **(P1)** job CI/CD web, nettoyage ESLint mobile (`react-hooks/set-state-in-effect`) et web (`&apos;`, types `any`) ; **(P2)** Redis Pub/Sub & observabilité (Sentry/Prometheus). **Constats supplémentaires vérifiés lors de cette étude :** divergence des manifestes K8s (`backend-deployment.yaml` resté à `replicas: 2` / `:latest` face à la prod monopod `1/1`), CI backend en Python 3.9 vs prod Python 3.11, goulot SQL `UPDATE_LOCATION` dans `ws.py`, diffusion WS séquentielle et limite Traefik `100 req/min/IP`.

---

## 3. Benchmark concurrentiel sourcé & Modèles économiques

### 3.1 Tableau comparatif concurrentiel (2024–2026)

| Acteur | Catégorie | Forces principales | Faiblesses / Manques vs PubRush | Modèle économique vérifié |
| :--- | :--- | :--- | :--- | :--- |
| **MisterGoodBeer** (+ **Schlouk Map**, racheté fin 2024/2025) | Repérage bars & Happy Hours (FR/EU) | Base dense de bars, tarifs pintes/happy hours, forte notoriété étudiante FR, réservations de groupes. | Zéro coordination live de groupe, aucun suivi temps réel, pas de comptes partagés, image centrée « alcool pas cher ». | Gratuit B2C + offres B2B bars (fiches/leads groupes) + ex-abonnement *Schlouk Club*. |
| **Barhops** & **PubCrawl** | Direct — Apps Pub Crawl (Int./EN) | Générateur IA de tournée (Barhops), join QR + carte amis + dual-cam (PubCrawl), jeux (*Pub Golf*, *Bar Bingo*). | **App obligatoire pour tous**, UX anglo-saxonne, confidentialité GPS non garantie, jeux souvent alcoolisés (incompatible Loi Évin / Gen Z sobre), pas de comptes ni B2B BDE. | Freemium / IAP + offres partenaires locaux. |
| **Le Grand Barathon** & **Barathon Géant** | Direct — Événements physiques géants (FR) | Marque forte >10 villes FR, 15–30 bars partenaires/ville, milliers de participants/édition. | 100 % événementiel ponctuel (inutilisable pour un groupe d'amis un jeudi soir ou un BDE autonome), lourdeur opérationnelle terrain. | Billetterie B2C par vagues (~14,99–16,99 €/j ; ~29,99 €/3 j ; VIP +7 à +10 €). |
| **Untappd** | Communauté / Check-in bières | Référence mondiale dégustation, badges, historique brasseries. | Niche passionnés, aucune coordination de sortie multi-bars en groupe, pas de dépenses ni sécurité. | Freemium + *Untappd Insiders* (5,99 $/mois ou 54,99 $/an) + B2B menus bars. |
| **WhatsApp / Messenger** | Bricolage #1 — Messagerie & GPS | Déjà installé chez 100 % du groupe (statu quo réel). | Chats illisibles à >8 pers., partage GPS individuel oublié actif ou coupé, pas d'itinéraire ni comptes partagés. | Gratuit (Meta). |
| **Partiful** & **Luma** | Bricolage #2 — Invitations / RSVP | **Partiful** : hyper-viral Gen Z via **lien web sans app**, sondages rapides. **Luma** : référence meetups/tech Europe. | S'arrêtent à la porte de la soirée : aucun suivi live multi-étapes ni gestion des dépenses. | Partiful : gratuit B2C, billetterie (~10 % + 2 $), *Partiful Plus*. Luma : 0 $ + 5 % billetterie ou *Luma Plus* (59 $/mois). |
| **Tricount**, **Splitwise**, **Sesterce** + **Wero** | Bricolage #3 — Dépenses & virements | **Tricount** (bunq) : 100 % gratuit sans limite en FR. **Wero** : virement instantané européen par n° de téléphone (<10 s). | **Splitwise** pénalisé par son paywall (4–5 dépenses/j). Tricount oblige à recréer un groupe hors contexte soirée. | Tricount : gratuit (produit d'appel bunq). Splitwise : Freemium/Pro. Wero : interbancaire gratuit. |
| **Bump (by amo)**, **Jagat**, **Find My**, **Life360** | Bricolage #4 — Localisation H24 | **Bump** (ex-Zenly) : UX carte fun, rapide, virale Gen Z en France. | **Surveillance H24** anxiogène entre connaissances ou en événement BDE ; pas d'itinéraire de soirée. | Gratuit (effets réseau). |
| **POV – Disposable Camera** | Bricolage #5 — Souvenirs de soirée | Note ~4,9/5, **QR sans app (web / App Clip)**, quota de photos + révélation collective le lendemain. | Mono-usage (photos uniquement). | Gratuit jusqu'à 10 invités, puis packs dès ~4,99 $ (25 invités). |
| **The Sorority**, **UMAY**, **App-Elles**, **SafeNow** | Sécurité nocturne (FR/EU) | **The Sorority** (>1M téléchargements) : entraide + lieux sûrs. **UMAY** : *Safe Places* + suivi trajet. **SafeNow** : alerte événementielle. | Apps « anxiogènes » peu ouvertes en soirée festive ; ne gèrent pas la logistique de tournée. | Gratuit B2C, mécénat, subventions collectivités / B2B lieux & festivals. |
| **Shotgun**, **Yurplan**, **Billetweb**, **HelloAsso**, **BDEasy** | Billetterie & BDE (FR) | Standards BDE en France (0 % sur HelloAsso, visibilité nuit sur Shotgun). | Gèrent l'avant (billet/entrée), **jamais le pendant** (dispatch 500 étudiants entre 12 bars, sécurité, eau, animation live). | HelloAsso 0 % ; Billetweb 0,29 € + 1 % TTC ; Yurplan 0,39 € + 1 % HT ; Shotgun ~2,75 % (min 0,30 €). |

### 3.2 Tendances marché (2024–2026) & axes de différenciation PubRush

**La douleur n°1 : « la fragmentation des 5 apps en une soirée ».** Pour sortir à 8–20 amis aujourd'hui, un groupe jongle entre WhatsApp (sondage/GPS), Google Maps/MisterGoodBeer (où aller), Tricount (tournées), appareil photo/POV (souvenirs) et Uber/UMAY (retour). À 23h30 avec 14 % de batterie et 1 barre en sous-sol, la coordination s'effondre.

**Quatre dynamiques favorables à PubRush :**
1. **L'essor « No-App-Required » (modèle Partiful / POV) :** un seul organisateur prépare ; 10 à 40 invités rejoignent en 5 s par lien web (`/join/[code]`), puis deviennent les futurs organisateurs.
2. **Gen Z *Sober Curious* & No-Low :** la progression du sans-alcool et de la modération impose un positionnement **« sortie conviviale multi-lieux »** (bars, mocktails, tapas, lieux atypiques) plutôt que *binge drinking*.
3. **Fatigue de la surveillance GPS H24 & peur des traces numériques :** le GPS éphémère (RAM 60 s, uniquement `started`) et les photos éphémères chiffrées répondent directement à l'anxiété des 18–30 ans et des DPO/écoles.
4. **Responsabilité accrue des BDE, écoles et municipalités :** l'affichage des points `water`, `security`, `first_aid` et le check-in « Bien rentré » créent un avantage décisif pour signer des partenariats institutionnels et étudiants.

**Quatre avantages défendables de PubRush :** (1) Mixte Web zéro-install + App native ; (2) *Privacy-by-design* vérifiable (zéro SQL GPS, purge RAM) ; (3) Tout-en-un léger conçu pour le mode dégradé (sous-sol, batterie faible, 1 main) ; (4) Socle B2B2C `PartnerEvent` déjà codé.

### 3.3 Modèles économiques réalistes & garde-fous réglementaires

Un abonnement B2C mensuel échoue sur les sorties occasionnelles (1 à 3 barathons/an -> churn massif dès M+2). Trois leviers progressifs sont recommandés :

1. **Horizon 0–6 mois — B2B2C « Événements Clés en Main » + Pass Ponctuel (hors paywall B2C de base) :**
   - **B2C gratuit jusqu'à ~15 participants** (incluant dépenses, carte, suivi, statuts) pour maximiser la viralité.
   - **Pack BDE / Association étudiante (99 € à 290 € HT/événement)** : carte brandée, spots `water`/`security`/`first_aid`, import de billets/codes (Shotgun/HelloAsso), broadcast staff live, stats anonymes de flux (ou sponsoring local non-alcool).
   - **Pack Entreprise / Team-Building (290 € à 690 € HT/événement)** : rallye urbain / afterwork multi-lieux *RGPD-ready*.
   - **Pass Grande Soirée B2C ponctuel (4,99 € à 9,99 € l'événement, sans abonnement, modèle POV)** pour EVG/EVJF/anniversaires >15 personnes (débloque grands groupes, thème mystère, export récap HD).
2. **Horizon 6–12 mois — Partenariats locaux neutres & Affiliation mobilité :**
   - Fiches établissements enrichies factuelles (capacité groupe, terrasse, planches, sans-alcool, réservation d'espace : 29–79 € HT/mois dans 2–3 villes pilotes) ; affiliation deep-link VTC fin de soirée (Uber/Bolt) ; mécénat/subventions prévention (dispositif Angela, collectivités).
3. **Horizon 12+ mois — Marque blanche Festivals & Collectivités (1 500 € – 5 000 € / événement) :** parcours urbains culturels/gastronomiques réutilisant le moteur temps réel sans install.

**Garde-fous légaux & stores obligatoires :**
- **Loi Évin (France) & Addictions France (*Trusted Flagger* DSA) :** interdiction stricte de toute incitation à boire (zéro gage alcoolisé, zéro compteur de verres), interdiction des formats publicitaires/interstitiels alcool sur mobile ; vendre de la **logistique de lieux et d'événements**, jamais de la publicité pour de l'alcool.
- **Apple App Store (Guideline 1.4.3) & Google Play :** classification d'âge adaptée (17+ probable si « barathon » mis en avant), zéro mécanique de surconsommation, inscription au **Small Business Program (15 % au lieu de 30 %)** pour les Pass B2C IAP ; facturation web directe (Stripe/virement, 0 % commission store) uniquement pour les contrats B2B événements/services physiques.
- **Paiements & DSP2 :** ne jamais héberger de cagnotte ni manipuler de fonds ; utiliser pubrush comme simple livre de comptes avec redirection vers **Wero / Lydia / Revolut**.

### 3.4 Sources externes vérifiées (2024–2026)

- **UX / PWA / Cartographie / Infra :**
  - W3C WCAG 2.2 Target Size Minimum (SC 2.5.8) : https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html
  - Apple Human Interface Guidelines — Dark Mode : https://developer.apple.com/design/human-interface-guidelines/dark-mode
  - Material Design 3 — Layout & Structure : https://m3.material.io/foundations/designing/structure
  - Web.dev — PWA Installation Prompt : https://web.dev/learn/pwa/installation-prompt
  - Apple Developer — Sending Web Push Notifications in Web Apps and Browsers : https://developer.apple.com/documentation/usernotifications/sending-web-push-notifications-in-web-apps-and-browsers
  - WebKit Blog (Web Push & Declarative Web Push) : https://webkit.org/blog/
  - Google Maps URLs (Walking Directions) : https://developers.google.com/maps/documentation/urls/get-started
  - Apple Map Links Reference (`dirflg=w`) : https://developer.apple.com/library/archive/featuredarticles/iPhoneURLScheme_Reference/MapLinks/MapLinks.html
  - Protomaps PMTiles & MapLibre : https://docs.protomaps.com/pmtiles/maplibre
  - OpenFreeMap : https://openfreemap.org/
  - Expo Monorepos Guide : https://docs.expo.dev/guides/monorepos/
  - Valkey (open-source Redis fork) : https://valkey.io/
- **Marché, Concurrents, Paiement & Réglementation :**
  - MisterGoodBeer & Schlouk Map : https://www.mistergoodbeer.com · https://www.schlouk-map.com
  - Le Grand Barathon & Barathon Géant : https://www.legrandbarathon.com · https://www.barathongeant.com
  - Barhop / Untappd : https://barhop.social · https://untappd.com
  - Luma & Bump (amo) : https://lu.ma · https://amo.co
  - Tricount & Wero : https://www.tricount.com · https://www.wero-wallet.eu
  - Sécurité nocturne : https://www.jointhesorority.com · https://www.app-elles.org
  - Billetterie BDE : https://shotgun.live · https://www.yurplan.com · https://www.billetweb.fr · https://www.helloasso.com
  - Loi Évin, prévention & consommation Gen Z : https://addictions-france.org · https://www.ofdt.fr · https://www.fondationrecherchealcoologie.org
  - Programmes commissions 15 % : https://developer.apple.com · https://play.google.com

---

## 4. Catalogue d'améliorations priorisées

Chaque proposition ci-dessous évalue systématiquement les **10 critères exigés** (besoin, état actuel, valeur/différenciation, réutilisation, composants, complexité/dépendances, temps humain avec IA / temps agent, coûts récurrents, risques, priorité).

### 4.1 Propositions retenues (`IMP-01` à `IMP-22`)

#### `IMP-01` — Finalisation `WEB-PILOT-001` (PR #6) & Socle OPS découpé en tâches indépendantes (`OPS-K8S-CI-001`, `OPS-PERF-MEASURE-001`, `SEC-WEB-AUTH-001`, `MOB-NAV-FIX-001`)
- **Besoin utilisateur résolu :** valider physiquement le pilote web invité (`PR #6`), aligner l'infrastructure et la CI, mesurer les goulots réels avant d'optimiser, sécuriser la session web et corriger les bugs de navigation mobile avant ouverture publique.
- **État actuel dans PubRush :** `WEB-PILOT-001` (PR #6) en attente de recette physique (`G0` + `P1–P7`) ; `ws.py:73-77` exécute 1 requête SQL par frame GPS ; `manager.py:184-192` broadcast séquentiellement ; Traefik bride à 100 req/min/IP ; CI tourne sur Python 3.9 vs 3.11 en prod ; `backend-deployment.yaml` diverge du monopod réel ; `offlineSync` manque d'idempotence ; pas d'écran mobile `join/[code]` ; régression `RegisterScreen` (`149/150` tests mobile).
- **Découpage en tâches indépendantes (arbitrage propriétaire : mesurer avant d'optimiser) :**
  1. **`WEB-PILOT-001` (Recette PR #6) :** recette physique `G0` + `P1–P7` via `private-recette-proxy.mjs` et merge sur `main`.
  2. **`OPS-K8S-CI-001` :** aligner `backend-deployment.yaml` sur monopod `1/1` + tags SHA, CI backend Python 3.11, workflow déploiement manuel approuvé + staging K3s.
  3. **`OPS-PERF-MEASURE-001` :** instrumentation et **mesure de charge réelle** (latence SQL `ws.py`, broadcast `WSManager`, saturation Traefik `100 req/min/IP` en Wi-Fi partagé) + Sentry filtré sans GPS. *Les optimisations (cache `ws.py`, broadcast borné, ajustement Traefik) ne sont engagées qu'après preuve par la mesure.*
  4. **`SEC-WEB-AUTH-001` :** migration Auth Web vers cookie `HttpOnly` + ticket WSS court (`POST /auth/ws-ticket`) et ajout `Idempotency-Key` sur `offlineSync.service.ts`.
  5. **`MOB-NAV-FIX-001` :** ajout route mobile `join/[code]`, correction pile `RegisterScreen.tsx` et mock `ux-nav-001.test.cjs`.
- **Valeur ajoutée & différenciation :** fiabilité mesurée sans sur-ingénierie prématurée, sécurité de session web et suppression des liens morts.
- **Réutilisation du code existant :** `pubrush-k8s/monopod/`, `pubrush-k8s/staging/`, pattern `Idempotency-Key` de `photo_mystery.py:75`, tests PR #6 et `ux-nav-001.test.cjs`.
- **Composants concernés :** Backend (`ws.py`, `manager.py`, `auth`, `sentry-sdk`), Mobile (`join/[code]`, `RegisterScreen.tsx`, `offlineSync.service.ts`), Web (`auth` / `join`), Infra/CI (`.github/workflows/deploy.yml`, `pubrush-k8s/`).
- **Complexité & dépendances :** Moyenne — tâches indépendantes exécutables en parallèle ou séquentiellement avant ouverture publique.
- **Estimation :** **4 à 6 jours humain cumulés (avec IA, recette incluse)** | **12 à 16 h agent** *(répartis sur les 5 sous-tâches indépendantes)*.
- **Coûts récurrents :** **0 €/mois** (Sentry Developer Free + Uptime gratuit + staging léger K3s ; ou **+6–12 €/mois** si second VPS staging isolé).
- **Risques sécurité / RGPD / non-régression :** filtrage strict `before_send` Sentry pour exclure `latitude`, `longitude`, `token`, `Authorization`, `email` ; ne jamais déployer `backend-deployment.yaml` à 2 réplicas sans Valkey ; conserver la publication EAS Preview intacte.
- **Priorité recommandée :** **P0 — Indispensable avant ouverture publique**.

---

#### `IMP-02` — Chronomètre persistant et synchronisé Mobile / Web *(Idée brief #1)*
- **Besoin utilisateur résolu :** tout le groupe (app mobile + invités web) partage exactement le même temps restant au bar, même après mise en veille, sous-sol ou arrivée en retard.
- **État actuel dans PubRush :** `BarathonStop.entered_at` / `left_at` existent déjà en DB (`models.py:196-204`) mais ne sont jamais écrits ; chrono uniquement local mobile ; double déclencheur ambigu (header + bottom panel) ; absent sur `/join/[code]`.
- **Valeur ajoutée & différenciation :** réalise la promesse cœur de PubRush (« tenir le rythme du groupe ») sur tous les écrans, avec bouton `+15 min` très demandé en soirée.
- **Réutilisation du code existant :** colonnes `entered_at`/`left_at` de `BarathonStop`, `max_time_in_bar_minutes`, `ServerClockCalibration` (PR #6), `activeBarathon.timer.ts`.
- **Composants concernés :** Backend (migration optionnelle `timer_ends_at` / `timer_extended_minutes`, endpoints `start-timer`/`extend-timer`, events WS `STOP_TIMER_STARTED`/`EXTENDED` + `server_time`), Mobile (`useActiveBarathonTracking`, suppression tap ambigu du header), Web (`join/[code]/page.tsx` bandeau chrono compact).
- **Complexité & dépendances :** Faible à moyenne — aucune dépendance bloquante (cohabite avec PR #6).
- **Estimation :** **1,5 à 2,5 jours humain (avec IA)** | **4 à 6 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** contrôler `role IN ('creator', 'co_host')` côté serveur sur les endpoints timer ; absorber la dérive d'horloge client via delta `server_time` ; zéro impact GPS.
- **Priorité recommandée :** **P0 — Indispensable & Quick Win majeur**.

---

#### `IMP-03` — Mode Soirée/Nuit OLED unifié, ergonomie 1-main & accessibilité WCAG AA Mobile
- **Besoin utilisateur résolu :** éviter l'éblouissement en bar/rue la nuit, libérer la carte (>55 % de l'écran) et permettre le pilotage d'une main en environnement bruyant sans faux taps.
- **État actuel dans PubRush :** mobile en mode clair forcé (`#FFFFFF`), header surchargé (boutons ~30–34 pt), contrastes chrono non conformes (`2,15:1` et `2,28:1`), carte écrasée à ~25–35 %, confirmations par `Alert.alert`.
- **Valeur ajoutée & différenciation :** alignement visuel immédiat avec le thème sombre OLED du Web (`#0F172A` + `#F59E0B`), haptique discrète (`expo-haptics`), bottom-sheet à 2 crans, *slide-to-confirm* sur l'étape suivante.
- **Réutilisation du code existant :** palette sombre `web/src/app/join/[code]/page.tsx`, composants `ActiveBarathonHeader.tsx` et `ActiveBarathonBottomPanel.tsx`.
- **Composants concernés :** Mobile (`ActiveBarathonHeader`, `ActiveBarathonBottomPanel`, `activeBarathon.styles.ts`, style carte nuit, `expo-haptics`).
- **Complexité & dépendances :** Moyenne — sans dépendance backend.
- **Estimation :** **2,5 à 4 jours humain (avec IA)** | **6 à 9 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** prévoir un toggle « Clair / Nuit / Auto » pour les après-midis en plein soleil ; respecter `Reduce Motion` ; ne pas déplacer ou masquer le bouton d'arrêt explicite.
- **Priorité recommandée :** **P0 — Indispensable avant ouverture publique**.

---

#### `IMP-04` — Navigation piétonne multi-apps (`IMP-04a`) & Tuiles `PMTiles` différées (`IMP-04b`) *(Idée brief #6)*
- **Besoin utilisateur résolu :** guider les participants vers le prochain bar avec leur app favorite (Apple Plans sur iOS, Google Maps/intent `geo:` sur Android) sans les enfermer dans Google Maps ; évaluer ensuite l'opportunité d'auto-héberger les tuiles (`PMTiles`) après validation du fond cartographique actuel.
- **État actuel dans PubRush :** boutons mobile et web verrouillés sur `google.com/maps` ; PR #6 (`WEB-PILOT-001`) a déjà borné le fond de carte actuel aux étapes publiques (`maxBounds`) avec `Referrer-Policy: no-referrer`.
- **Découpage arbitré :**
  - **`IMP-04a` (Prioritaire — Navigation multi-apps) :** sélecteur Apple Plans (`dirflg=w`) / Google Maps / intent `geo:` (+ option boussole in-app ultérieure). *(Waze est écarté pour la marche car dédié à l'automobile.)*
  - **`IMP-04b` (Reporté post-validation fond actuel) :** migration vers tuiles vectorielles Protomaps `PMTiles` sur Cloudflare R2 (~0–2 €/mois), **uniquement après recette physique et validation du fond cartographique actuel** de la PR #6.
- **Valeur ajoutée & différenciation :** UX piétonne iOS nettement améliorée dès `IMP-04a`, sans complexité d'hébergement de tuiles prématurée.
- **Réutilisation du code existant :** `activeBarathonNavigation.service.ts`, `getExternalDirectionsUrl` (`web/src/lib/barathon/types.ts`), `GuestBarathonMap.tsx` (`maplibre-gl` PR #6).
- **Composants concernés :** Mobile (`activeBarathonNavigation.service.ts`), Web (`DirectionsActionSheet` ; et ultérieurement `mapStyle.ts` + R2 pour `IMP-04b`).
- **Complexité & dépendances :** Faible (`IMP-04a`) ; `IMP-04b` dépend de la validation terrain du fond PR #6.
- **Estimation :** `IMP-04a` = **1 jour humain (avec IA)** | **2 à 3 h agent** · `IMP-04b` (`PMTiles`, différé) = **1 jour humain** | **2 à 3 h agent**.
- **Coûts récurrents :** **0 €/mois** pour `IMP-04a` (`0–2 €/mois` si `IMP-04b` activé plus tard).
- **Risques sécurité / RGPD / non-régression :** passer **uniquement les coordonnées publiques du bar de destination** dans les liens Apple Plans/Google Maps (jamais l'origine GPS utilisateur) ; maintenir `maxBounds` sur les étapes publiques.
- **Priorité recommandée :** **`IMP-04a` = P1 (avec mode soirée/accessibilité)** · **`IMP-04b` (`PMTiles`) = P2 (reporté après validation fond actuel)**.

---

#### `IMP-05` — Partage des dépenses 2.0 : Édition, Sync WS, Tournée 1-tap, Parité Web & Pont Wero/Lydia *(Idée brief #10)*
- **Besoin utilisateur résolu :** éviter d'ouvrir Tricount/Splitwise en soirée, corriger une erreur de saisie immédiatement, voir son solde même en invité web et rembourser en 1 clic le lendemain.
- **État actuel dans PubRush :** `BarathonExpense` gère création et soldes sur mobile uniquement ; pas d'édition/suppression ; pas de WS live ; masqué hors Maître des comptes ; absent du web.
- **Valeur ajoutée & différenciation :** 3× plus rapide que Tricount en soirée grâce au contexte déjà constitué (groupe + bar courant pré-rempli pour « Tournée en 1 tap ») ; pont pragmatique vers **Wero / Lydia / Revolut** sans commission ni agrément bancaire.
- **Réutilisation du code existant :** `backend/app/api/routes/expenses.py`, `BarathonExpense` & `BarathonExpenseBeneficiary`, `WSManager`, écrans dépenses mobile.
- **Composants concernés :** Backend (`PATCH`/`DELETE /expenses/{id}` avec contrôle payeur/host/`co_host`, lecture soldes ouverte à tout participant approuvé, event WS `EXPENSE_UPDATED`), Mobile (UI édition, bouton Tournée 1-tap, export texte bilan WhatsApp), Web (onglet Dépenses léger sur `/join/[code]`).
- **Complexité & dépendances :** Faible à moyenne — aucune dépendance lourde.
- **Estimation :** **2,5 à 3,5 jours humain (avec IA)** | **7 à 9 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** ne jamais stocker d'IBAN ni encaisser d'argent (hors champ DSP2) ; si un lien/pseudo Revolut/Lydia est ajouté dans le profil, le rendre optionnel et couvert par `DELETE /me`.
- **Priorité recommandée :** **P1 — Quick Win rétention majeure**.

---

#### `IMP-06` — Statut des participants, confirmation d'arrivée & Mode Rattrapage Express *(Idée brief #5)*
- **Besoin utilisateur résolu :** savoir en un coup d'œil qui est *Sur place / En route / En pause / Rentré* même sans partage GPS, et orienter instantanément les 30–40 % de retardataires (« où êtes-vous et vous bougez quand ? »).
- **État actuel dans PubRush :** aucun statut structuré ; seule la présence WS / position GPS brute existe.
- **Valeur ajoutée & différenciation :** résout l'objection des participants qui refusent le GPS ; le calcul de proximité 50 m reste **100 % local côté client** pour suggérer une confirmation douce *« Tu sembles arrivé — Confirmer ? »* ; l'écran *Rattrapage Express* sur `/join/[code]` combine barre actuelle + chrono restant + bouton « J'arrive dans 15 min ».
- **Réutilisation du code existant :** `WSManager` (dictionnaire éphémère en RAM par `barathon_id` + TTL), `entered_at`/`max_time_in_bar_minutes`, `useActiveBarathonTracking.ts` (hystérésis 50 m déjà codée), `/join/[code]`.
- **Composants concernés :** Backend (messages WS `PARTICIPANT_STATUS_UPDATE` en RAM + snapshot à la reconnexion), Mobile (pilule synthétique `5/8 au bar · 2 en route` + bottom-sheet + bannière arrivée locale), Web (`/join/[code]` pilule statut + vue Late Joiner).
- **Complexité & dépendances :** Moyenne — nécessite `IMP-02` (chrono serveur) pour l'alerte de départ imminent aux retardataires.
- **Estimation :** **2 à 3 jours humain (avec IA)** | **5 à 8 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** aucune écriture GPS en base ; statut purement déclaratif et éphémère purgé à la clôture ; bottom-sheet dédiée pour ne pas surcharger la carte.
- **Priorité recommandée :** **P1 — Haute valeur quotidienne**.

---

#### `IMP-07` — Retour en sécurité (« Home Safe » 1-tap, binôme & spots secours) *(Idée brief #12)*
- **Besoin utilisateur résolu :** rassurer le groupe qu'on est bien rentré sans messages anxieux à 3 h du matin et accéder en 1 tap aux VTC, numéros d'urgence et points sûrs (`water`, `security`, `first_aid`).
- **État actuel dans PubRush :** bouton `Quitter` sec en rouge, puis écran de fin sans suivi bienveillant ; `PartnerEventSpot` modélise déjà `water`/`security`/`first_aid` mais uniquement dans les événements partenaires.
- **Valeur ajoutée & différenciation :** positionnement éthique fort auprès de la Gen Z, des BDE et des stores Apple/Google, tout en restant 100 % sobre et non anxiogène (« Je rentre » → coupe le GPS live + notification locale optionnelle « Bien rentré ? » après 35 min → « Je suis bien rentré ✅ »).
- **Réutilisation du code existant :** `PartnerEventSpot` (`security`/`water`/`first_aid`), `/ws/me` (`send_to_user`) ou statut RAM post-clôture TTL 4 h, `expo-notifications` local.
- **Composants concernés :** Backend (statut RAM post-clôture `going_home`/`arrived_home` avec purge automatique 4 h + optionnel binôme de retour `buddy_user_id` en RAM), Mobile & Web (drawer « Retour & Secours » avec deep-links VTC/112 et bouton 1-tap « Bien rentré »).
- **Complexité & dépendances :** Faible à moyenne — aucune migration DB lourde requise.
- **Estimation :** **2 à 3 jours humain (avec IA)** | **5 à 7 h agent**.
- **Coûts récurrents :** **0 €/mois** *(opportunité future d'affiliation VTC neutre)*.
- **Risques sécurité / RGPD / non-régression :** **critique** — ne jamais stocker d'adresse domicile ni de trajet GPS retour ; afficher clairement que PubRush n'est pas un service d'urgence (renvoi 112/Umay/App-Elles) ; éviter tout badge rouge alarmiste « Non rentré ! ».
- **Priorité recommandée :** **P1 — Différenciateur marque & BDE fort**.

---

#### `IMP-08` — Messages rapides prédéfinis & Micro-votes collectifs 100 % WebSocket *(Idée brief #7)*
- **Besoin utilisateur résolu :** trancher vite une décision de groupe (« On reste +15 min ? », « Bar A ou Bar B ? ») et envoyer un ping rapide (« On bouge dans 5 min », « Attendez-moi dehors ») sans basculer sur WhatsApp.
- **État actuel dans PubRush :** seuls les événements système (`BARATHON_NEXT_STEP`, etc.) existent ; aucun ping ni sondage live.
- **Valeur ajoutée & différenciation :** **zéro texte libre (dictionnaire fermé enum)** = zéro modération UGC/DSA, zéro bruit, utilisable à une main ; relié directement aux actions (`replace-stop`, `extend-timer`).
- **Réutilisation du code existant :** `WSManager`, `InMemoryRateLimiter` (adapté par `user_id`), `replace-stop` existant.
- **Composants concernés :** Backend (handlers WS `QUICK_PING` et `POLL_CREATE`/`POLL_VOTE` en RAM TTL 2–5 min, rate-limit `1 ping / 30 s / user`), Mobile & Web (barre de pings rapides + carte vote 2 min).
- **Complexité & dépendances :** Faible à moyenne — dépend du durcissement `WSManager` (`IMP-01` broadcast borné).
- **Estimation :** **2,5 à 4 jours humain (avec IA)** | **7 à 10 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** **100 % WS** impératif pour éviter l'explosion de requêtes HTTP sous le plafond Traefik 100 req/min/IP ; texte fermé uniquement pour éviter tout abus/XSS.
- **Priorité recommandée :** **P1 — Très fort impact usage live**.

---

#### `IMP-09` — Contrôle des invités à 3 modes configurables & Délégation sécurisée `co_host` (`INVITE-CONTROL-001`) *(Idée brief #2)*
- **Besoin utilisateur résolu :** protéger par défaut les barathons contre les intrusions ou fuites de lien, tout en permettant à l'organisateur de choisir la souplesse adaptée à sa soirée et de déléguer la gestion à des co-organisateurs de confiance.
- **État actuel dans PubRush :** entrée immédiate sur `join_code` sans approbation ni fermeture ; `BarathonParticipant.role = 'co_host'` existe dans la contrainte SQL (`models.py:130`) mais est totalement inexploité.
- **Arbitrage propriétaire retenu — Trois modes configurables + `co_host` :**
  1. **`manual_approval` (approbation manuelle — mode par défaut) :** les nouveaux arrivants entrent en statut `pending` (salle d'attente) jusqu'à validation 1-tap par le créateur ou un `co_host` (notification temps réel `/ws/me`).
  2. **`open_code` (accès libre par code/QR) :** entrée immédiate pour les groupes ouverts de confiance.
  3. **`closed` (invitations fermées) :** verrouillage complet bloquant toute nouvelle adhésion, complété par la régénération du `join_code`.
  - **Délégation sécurisée `co_host` :** le créateur nomme 1 à N `co_host` autorisés à approuver/refuser les invités, gérer le chrono (`IMP-02`) et faire avancer les étapes, sans jamais pouvoir supprimer le barathon ni révoquer le créateur.
- **Valeur ajoutée & différenciation :** répond directement au besoin de sécurité avant ouverture publique tout en évitant le goulot d'étranglement sur une seule personne grâce à `co_host`.
- **Réutilisation du code existant :** `BarathonParticipant.role = 'co_host'`, `join_code`, exclusion `DELETE /{id}/participants/{user_id}`, `/ws/me`.
- **Composants concernés :** Backend (migration `invitation_mode` enum/check default `'manual_approval'`, `BarathonParticipant.status` `pending/approved/rejected`, **audit exhaustif de tous les filtres SQL et WS**, droits `co_host` dans `deps/barathons.py`, `regenerate-join-code`), Mobile & Web (sélecteur 3 modes, écran d'attente invité clair, file d'approbation 1-tap hôte/`co_host`).
- **Complexité & dépendances :** Moyenne — **prioritaire avant ouverture publique**.
- **Estimation :** **2,5 à 3,5 jours humain (avec IA)** | **7 à 9 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** **risque critique d'oubli de filtre** — un participant `pending` ou `rejected` ne doit **jamais** recevoir la liste des `stops`, les dépenses ni les frames GPS WS ; prévoir un plafond anti-spam `pending` (max 30 par barathon).
- **Priorité recommandée :** **P0 — Indispensable avant ouverture publique**.

---

#### `IMP-10` — PWA installable & Cache App-Shell hors-ligne sûr *(Idée brief #4 — Lot A)*
- **Besoin utilisateur résolu :** épingler PubRush Web sur l'écran d'accueil pour un accès plein écran 1-tap pendant la soirée et conserver l'itinéraire lisible en sous-sol sans réseau.
- **État actuel dans PubRush :** aucun `manifest.webmanifest`, aucun Service Worker sur `web/`.
- **Valeur ajoutée & différenciation :** transforme la web-app invitée (PR #6) en expérience quasi-native sans passage par l'App Store ; UX dual-track dédiée (Android `beforeinstallprompt` vs tutoriel visuel iOS « Partager → Sur l'écran d'accueil » affiché uniquement *après* avoir rejoint).
- **Réutilisation du code existant :** `web/public/`, `web/src/app/layout.tsx`, `web/next.config.ts`.
- **Composants concernés :** Web (`manifest.ts`, icônes `192/512/maskable`, `public/sw.js` minimal, bannière `PwaInstallPrompt`), Infra (headers cache/CSP Next.js).
- **Complexité & dépendances :** Moyenne — dépend de PR #6.
- **Estimation :** **2 à 3 jours humain (avec IA)** | **5 à 7 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** **règle absolue** — le Service Worker ne cache *que* les assets statiques `/_next/static/*` et icônes ; exclusion stricte Network-Only de `/api/*`, `/ws/*`, `/photo-mystery/*`, `/delete-account`, `/admin` et zéro coordonnée GPS en cache ; ne jamais bloquer `/join/[code]` au premier chargement par un prompt d'installation.
- **Priorité recommandée :** **P1 — Indispensable pour l'expérience Web Soirée**.

---

#### `IMP-11` — Interface Organisateur Web complète (Auth `HttpOnly` + Création + Pilotage Live) *(Idée brief #3)*
- **Besoin utilisateur résolu :** créer et préparer confortablement un parcours sur ordinateur (ou navigateur mobile) puis piloter la soirée sans obliger l'organisateur (ou son `co_host`) à utiliser Expo/app native.
- **État actuel dans PubRush :** 0 écran organisateur web ; auth web actuelle en `localStorage` ; WSS via `?token=<JWT>`.
- **Valeur ajoutée & différenciation :** supprime totalement la barrière d'installation App Store côté organisateur (levier majeur pour BDE, entreprises et créateurs ponctuels) et sécurise la session web via cookie `HttpOnly` + ticket WSS court (`POST /auth/ws-ticket`).
- **Réutilisation du code existant :** ~90 % de l'API FastAPI existante + briques PR #6 (`GuestBarathonMap.tsx` généralisé en `BarathonMap.tsx`, `wsClient.ts`, `types.ts`).
- **Composants concernés :** Backend (`POST /auth/ws-ticket` TTL 30 s usage unique, cookies/BFF auth), Web (Lot 1 : `/app/login`, `/app/barathons`, `/app/barathons/new` wizard 3 étapes ; Lot 2 : `/app/barathons/[id]/host` pilotage 1-main), Mobile (aucune régression).
- **Complexité & dépendances :** Moyenne à élevée — découper en 2 lots ; dépend du merge PR #6 et de `IMP-02` (chrono serveur).
- **Estimation :** **8 à 12 jours humain (avec IA)** | **20 à 30 h agent** *(Lot 1 Création ~4–5 j ; Lot 2 Pilotage Live ~4–7 j)*.
- **Coûts récurrents :** **0 €/mois** (2 pods `pubrush-web` déjà déployés).
- **Risques sécurité / RGPD / non-régression :** protection CSRF sur mutations cookie `HttpOnly` (`SameSite=Lax` + contrôle `Origin`) ; supprimer le JWT en `localStorage` pour les comptes web ; préserver `/delete-account` et `/admin`.
- **Priorité recommandée :** **P1 (Lot 1 Création) / P2 (Lot 2 Pilotage Live complet)**.

---

#### `IMP-12` — Souvenirs de soirée (« PubRush Recap Card » 9:16) & Rituel J+1 *(Idée brief #8)*
- **Besoin utilisateur résolu :** prolonger la soirée le lendemain à 11 h avec un souvenir esthétique partageable (Instagram Stories / WhatsApp) et inciter naturellement à solder les comptes et sauvegarder le parcours.
- **État actuel dans PubRush :** écran `past` et `barathon-details` statiques ; aucune boucle de réengagement J+1 ni visuel partageable.
- **Valeur ajoutée & différenciation :** moteur viral gratuit (modèle Strava *Year in Sport* / Polarsteps) qui transforme chaque participant en ambassadeur **sans stocker de trace GPS ni d'album photo lourd**. Carte schématique générée 100 % côté client à partir des noms/coordonnées publiques des `BarathonStop`, durées (`entered_at` → `left_at`), rôles festifs et podium Photo Mystère optionnel.
- **Réutilisation du code existant :** `BarathonStop`, `entered_at`/`left_at`, `BarathonParticipantRole`, `BarathonExpense` (bilan), `SavedBarathon`, `PhotoResult`.
- **Composants concernés :** Mobile (`react-native-view-shot` + `expo-sharing`, notification locale planifiée J+1 11h30), Web (export Canvas/SVG PNG sur écran post-clôture), Backend (aucun stockage image requis).
- **Complexité & dépendances :** Faible à moyenne — gagne beaucoup de richesse avec `IMP-02` (`entered_at`/`left_at` alimentés).
- **Estimation :** **2 à 3 jours humain (avec IA)** | **5 à 8 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** toggle « Masquer les pseudos » actif par défaut avant export public ; zéro coordonnée GPS utilisateur affichée (uniquement les adresses publiques des bars) ; respect strict de l'opt-in notification J+1.
- **Priorité recommandée :** **P1 — Meilleur levier viral organique post-soirée**.

---

#### `IMP-13` — Activation progressive & Évolution de Photo Mystère (Parité Web, Podium & Défis sans photo) *(Idée brief #9)*
- **Besoin utilisateur résolu :** animer les temps d'attente entre amis et en groupes mixtes/BDE avec un jeu rapide et respectueux de la vie privée, sans exclure les invités web ni dépendre uniquement d'une bonne lumière de bar.
- **État actuel dans PubRush :** `PHOTO-001` codé (RAM 32 MiB chiffrée AES-GCM, purge stricte), mais **OFF en prod**, sans UI de jeu sur `/join/[code]`, sans score cumulé de soirée ni défis légers texte.
- **Valeur ajoutée & différenciation :** modèle validé par le succès de *POV Disposable Camera* (éphémère + révélation collective), enrichi d'un **podium de soirée remis à zéro à chaque barathon** et de **défis d'observation sans alcool** (ex. quiz musical/décor du bar) si la caméra est refusée ou le quota RAM saturé.
- **Réutilisation du code existant :** `backend/app/api/routes/photo_mystery.py`, `photo_service.py`, `web/src/app/photo-capture/page.tsx`, `PhotoMysteryModal.tsx`.
- **Composants concernés :** Backend (endpoint agrégé podium `barathon_id`, accès web invité sécurisé si activé, variantes défis texte légères en phase 2), Mobile (`PhotoMysteryModal` + podium), Web (intégration vote/résultat + capture directe dans `/join/[code]`).
- **Complexité & dépendances :** Moyenne — activation prod soumise au test physique + monitoring du budget RAM `32 MiB` (ou migration Valkey `IMP-22` avant les grands événements BDE).
- **Estimation :** **2 à 3 jours humain** (Activation + Parité Web + Podium) + **2 j** (Défis texte) | **6 à 10 h agent**.
- **Coûts récurrents :** **0 €/mois** (RAM VPS / Valkey).
- **Risques sécurité / RGPD / non-régression :** **strict respect Apple 1.4.3 / Loi Évin** (zéro gage alcoolisé), conservation stricte du bouton *Passer* et *Signaler/Supprimer*, strip EXIF Pillow vérifié, aucune mise en cache SW sur `/photo-mystery/*`.
- **Priorité recommandée :** **P1 (Activation + Parité Web + Podium)** / **P2 (Variantes défis sans photo)**.

---

#### `IMP-14` — Planification collaborative pré-soirée & Partage de parcours `SavedBarathon` *(Idée brief #11)*
- **Besoin utilisateur résolu :** alléger la charge mentale de l'organisateur avant le jour J (choix de la date et suggestions de bars par le groupe) et permettre de réutiliser/cloner des itinéraires éprouvés.
- **État actuel dans PubRush :** `SavedBarathon` est strictement privé ; le créateur choisit seul la date et tous les bars avant d'inviter.
- **Valeur ajoutée & différenciation :** rapproche PubRush du flux d'engagement pré-soirée de Partiful dès J-3 et ouvre un canal SEO/viral (« Cloner ce parcours Quartier Saint-Michel »).
- **Réutilisation du code existant :** `SavedBarathon` & `SavedBarathonStop` (`models.py:290-326`), `/bars/search`, page `/join/[code]` en statut `planned`.
- **Composants concernés :** Backend (`share_token` non listé sur `SavedBarathon` + endpoint `clone`, tables/JSON légers pour vote créneau/suggestions bars sur barathon `planned`), Mobile & Web (boîte à idées + vote +1 sur `/join/[code]` avant `start`).
- **Complexité & dépendances :** Moyenne — pas de dépendance bloquante.
- **Estimation :** **3 à 4,5 jours humain (avec IA)** | **8 à 12 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** partage uniquement par lien non listé (évite un catalogue public UGC à modérer) ; aucune donnée personnelle du créateur du template exposée lors du clonage.
- **Priorité recommandée :** **P1 (Partage lien `SavedBarathon`)** / **P2 (Boîte à idées & sondage date pré-soirée)**.

---

#### `IMP-15` — Extension Push & Règles avancées de salle d'attente *(Fusionné pour le cœur avec `IMP-09`)*
- **Besoin utilisateur résolu :** compléter le mode `manual_approval` (`IMP-09`) par des notifications hors-écran (Push) lorsque le créateur ou les `co_host` ont verrouillé leur smartphone.
- **État actuel dans PubRush :** couvert en temps réel au premier plan via `/ws/me` dans `IMP-09`.
- **Valeur ajoutée & différenciation :** réduit le délai d'attente dans la rue quand l'organisateur range son téléphone.
- **Réutilisation du code existant :** `IMP-09` (`INVITE-CONTROL-001`) + service unifié `IMP-16`.
- **Composants concernés :** Backend (`NotificationService` branché sur `GUEST_APPROVAL_REQUESTED`), Mobile & Web (actions rapides notification).
- **Complexité & dépendances :** Faible (extension directe dépendant de `IMP-09` et `IMP-16`).
- **Estimation :** **0,5 à 1 jour humain (avec IA)** | **2 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** aucun identifiant sensible ni donnée GPS dans le payload push.
- **Priorité recommandée :** **P2 — Livré avec le lot Push `IMP-16`**.

---

#### `IMP-16` — Notifications Push unifiées (Web Push VAPID + Expo Push API) *(Idée brief #4 — Lot B)*
- **Besoin utilisateur résolu :** prévenir les participants même téléphone en poche/écran verrouillé lors du démarrage du barathon, d'un changement de bar, de la fin du chrono (`T-5 min`) ou d'une demande d'approbation.
- **État actuel dans PubRush :** notifications locales uniquement côté mobile (`expo-notifications`), rien sur serveur ni sur le web.
- **Valeur ajoutée & différenciation :** parité multiplateforme complète sans dépendance ni coût Firebase/OneSignal grâce à `pywebpush` (VAPID auto-hébergé) + Expo Push API derrière un service unique.
- **Réutilisation du code existant :** `activeBarathonNotifications.service.ts`, table `users` (`ON DELETE CASCADE`).
- **Composants concernés :** Backend (table `push_subscriptions` `web_push`/`expo`, `NotificationService`, nettoyage 404/410 et `DELETE /me`), Web (Service Worker `push`/`notificationclick` + soft-prompt après installation iOS standalone ou Android), Mobile (enregistrement `ExpoPushToken`).
- **Complexité & dépendances :** Moyenne — dépend de `IMP-10` (PWA Manifest + SW).
- **Estimation :** **3 à 5 jours humain (avec IA)** | **8 à 12 h agent**.
- **Coûts récurrents :** **0 €/mois** (clés VAPID K8s + Expo Push gratuit).
- **Risques sécurité / RGPD / non-régression :** respecter `userVisibleOnly: true` (iOS révoque la permission en cas de push silencieux) ; aucune coordonnée GPS dans le payload push ; purge `CASCADE` à la suppression de compte et à l'expiration invité.
- **Priorité recommandée :** **P2 — Moyen terme (après PWA de base)**.

---

#### `IMP-17` — Rôles Festifs Actifs (« Super-pouvoirs 1-tap »)
- **Besoin utilisateur résolu :** rendre utiles les rôles festifs (`Maître du trajet`, `Maître des comptes`, `Capitaine Sécurité / Sam`, `Photographe`) au lieu qu'ils restent purement décoratifs après le lancement.
- **État actuel dans PubRush :** tables `Role` et `BarathonParticipantRole` (`models.py:213-253`) déjà en place, avec seulement un affichage en modale et 2 contrôles de base.
- **Valeur ajoutée & différenciation :** personnalise l'interface de soirée selon le rôle (ex. *Maître des comptes* voit le bouton flottant « Tournée 1-tap » ; *Capitaine Sécurité* voit les confirmations « Bien rentré » et un ping « Pause eau » ; *Photographe* accède en 1 tap à Photo Mystère) tout en allégeant l'organisateur.
- **Réutilisation du code existant :** `BarathonParticipantRole` + rôles existants.
- **Composants concernés :** Backend (permissions déléguées encadrées et révocables), Mobile & Web (raccourcis contextuels par rôle dans la barre d'action).
- **Complexité & dépendances :** Faible — s'appuie sur `IMP-05`, `IMP-07`, `IMP-08`, `IMP-13`.
- **Estimation :** **1,5 à 2 jours humain (avec IA)** | **4 à 5 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** le créateur garde toujours la main ; les rôles festifs ne donnent jamais accès à des actions destructives (`DELETE` barathon).
- **Priorité recommandée :** **P1/P2 — Très bon levier d'attachement produit**.

---

#### `IMP-18` — Mode Festival & BDE Live (Passeport d'étapes, Broadcast staff & Import QR billetterie)
- **Besoin utilisateur résolu :** équiper les BDE, associations, team-buildings et organisateurs de tournées urbaines (100 à 1 000 participants) pour coordonner les flux entre bars, diffuser des alertes sécurité/affluence et offrir des animations aux sponsors sans alcool.
- **État actuel dans PubRush :** 70 % de l'infrastructure déjà codée (`PartnerEvent`, `EventTicket`, `PartnerEventSpot`, `MapFilter`, `/admin/events`).
- **Valeur ajoutée & différenciation :** **moteur économique #1 (B2B2C)** et d'acquisition de masse (1 BDE = plusieurs centaines d'utilisateurs en une soirée), là où Shotgun/HelloAsso s'arrêtent à l'entrée de l'événement.
- **Réutilisation du code existant :** `PartnerEvent`, `EventTicket`, `PartnerEventSpot`, `/admin/events`, `WSManager`.
- **Composants concernés :** Backend (table `partner_event_checkins`, QR signés par spot, broadcast WS global à tous les `barathons` liés à `partner_event_id`, import CSV de codes billets tiers), Web `/admin` & `/join/[code]` (vue Passeport + bandeau alerte staff), Mobile (`PartnerEventMapScreen`).
- **Complexité & dépendances :** Moyenne à élevée — dépend de `IMP-01` (stabilité WS/Traefik pour 200+ participants simultanés) et idéalement de `IMP-22` (Valkey) au-delà de ~500–800 WS concurrents.
- **Estimation :** **5 à 7 jours humain (avec IA)** | **14 à 18 h agent**.
- **Coûts récurrents :** **0 €/mois** *(génère des revenus B2B : 99–690 €/événement)*.
- **Risques sécurité / RGPD / non-régression :** **strict respect Loi Évin / Apple 1.4.3** — les tampons et récompenses du Passeport doivent récompenser la présence, le passage au stand `water`/prévention ou des goodies/softs, jamais l'achat/consommation d'alcool ; statistiques admin 100 % agrégées/anonymisées.
- **Priorité recommandée :** **P3 — Backlog long terme (après validation du cœur B2C et ouverture publique)**.

---

#### `IMP-19` — Pont Universel Mobile ↔ Web (Universal Links / App Links) & Conversion Invité → Compte J+1
- **Besoin utilisateur résolu :** ouvrir automatiquement l'app mobile si installée lors d'un clic sur `https://pubrush.com/join/[code]` (ou sinon le web sans écran mort) et transformer les invités web conquis en utilisateurs inscrits le lendemain.
- **État actuel dans PubRush :** `pubrush://join/` existe dans le code web mais aucun écran mobile correspondant n'est routé ; aucune passerelle entre session invité et compte permanent.
- **Valeur ajoutée & différenciation :** boucle de conversion invité → futur organisateur sans aucune friction imposée pendant la soirée.
- **Réutilisation du code existant :** route web `/join/[code]`, Expo Router (`mobile/src/app/`), `RegisterScreen` (après correction `IMP-01`).
- **Composants concernés :** Mobile (`associatedDomains` / `intentFilters`, écran `join/[code]`), Web (`/.well-known/apple-app-site-association`, `assetlinks.json`, CTA post-clôture « Sauvegarder mon récap »), Backend (`POST /auth/claim-guest` rattachant l'historique invité éligible au nouveau compte).
- **Complexité & dépendances :** Moyenne — dépend de `IMP-01` (écran mobile `join/[code]`) et des builds natifs Apple/Google Stores (`BACKLOG.md` P0 bis).
- **Estimation :** **2 à 3 jours humain (avec IA)** | **5 à 8 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** `claim-guest` exige la détention du JWT invité valide et une action explicite de l'utilisateur ; jamais de récupération d'identité par simple pseudo.
- **Priorité recommandée :** **P2 — Moyen terme (aligné ouverture stores)**.

---

#### `IMP-20` — Mode Éco Batterie (<20 %) & Sous-sol Proactif
- **Besoin utilisateur résolu :** éviter la panne de batterie à minuit causée par le trio MapLibre/Maps + GPS + WebSocket, permettant à chacun de garder l'adresse du bar et les outils de retour en sécurité.
- **État actuel dans PubRush :** mode Sous-sol réactif sur perte réseau ; aucune gestion d'économie d'énergie.
- **Valeur ajoutée & différenciation :** prouve la maîtrise des vraies conditions nocturnes et protège les notes sur les stores (« ne vide pas ma batterie »).
- **Réutilisation du code existant :** vue liste fallback déjà présente dans `GuestBarathonMap.tsx` / `join/[code]`, thème sombre OLED (`IMP-03`).
- **Composants concernés :** Mobile (`expo-battery`, toggle 1-tap `⚡ Éco` masquant la carte et espaçant le GPS), Web (toggle masquant MapLibre et conservant vue liste + QR local + retour en sécurité).
- **Complexité & dépendances :** Faible (S/M).
- **Estimation :** **1 à 1,5 jour humain (avec IA)** | **3 à 4 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** indiquer clairement à l'utilisateur que le partage GPS est mis en pause en mode Éco.
- **Priorité recommandée :** **P2 — Quick Win différenciant**.

---

#### `IMP-21` — Mode Parcours Mystère (étape suivante cachée) & Météo du Bar Éphémère (tags TTL 2 h)
- **Besoin utilisateur résolu :** surprendre les participants lors d'un anniversaire/EVG/EVJF (étape suivante révélée au départ) et éviter d'arriver devant un bar bondé/fermé grâce aux tags fermés temps réel du groupe ou de l'événement (`Calme`, `Bonne ambiance`, `Blindé`, `File longue`).
- **État actuel dans PubRush :** tous les stops sont visibles dès le début ; `/bars/nearby` n'a aucune info d'affluence en direct.
- **Valeur ajoutée & différenciation :** deux fonctions originales à très fort potentiel bouche-à-oreille qui exploitent directement les données temps réel sans complexifier l'interface par défaut.
- **Réutilisation du code existant :** `Barathon` / `BarathonStop`, `WSManager` cache TTL RAM, `replace-stop`.
- **Composants concernés :** Backend (booléen `is_mystery_route` + masquage sérialisation stops futurs pour non-hosts ; cache RAM tags bars TTL 2 h), Mobile & Web (animation révélation stop + sélecteur tag fermé 1-tap).
- **Complexité & dépendances :** Faible à moyenne.
- **Estimation :** **2,5 à 3,5 jours humain (avec IA)** | **6 à 9 h agent**.
- **Coûts récurrents :** **0 €/mois**.
- **Risques sécurité / RGPD / non-régression :** tags strictement fermés (pas d'avis texte libre = aucun risque diffamation envers les établissements) ; bouton accessibilité optionnel permettant de connaître le quartier en mode Parcours Mystère.
- **Priorité recommandée :** **P2/P3 — Moyen terme (après consolidation cœur)**.

---

#### `IMP-22` — Scalabilité Multi-Pod (Valkey RAM-only K3s) & Partage TypeScript (`openapi-typescript` → `packages/shared`)
- **Besoin utilisateur résolu :** permettre le déploiement *zero-downtime* (2+ pods backend), absorber >800–1 500 WebSockets simultanés (grands événements BDE), porter Photo Mystère en multi-pod sans écriture disque et éliminer la dérive de types Mobile/Web.
- **État actuel dans PubRush :** prod bloquée en monopod `1/1` à cause du `WSManager` et de `emptyDir` `/tmp` Photo Mystère ; `mobile/` et `web/` dupliquent leurs DTOs TypeScript.
- **Valeur ajoutée & différenciation :** passage à l'échelle propre sans surcoût cloud en utilisant **Valkey single-node en RAM pure** (`save ""`, `appendonly no`, TTL auto) + `openapi-typescript` dès aujourd'hui avant `packages/shared` si >30 % de logique partagée.
- **Réutilisation du code existant :** ADR-07 (`docs/DECISIONS.md`), `pubrush-k8s/hpa.yaml`, `WSManager`, `photo_storage.py`.
- **Composants concernés :** Infra K3s (Deployment Valkey `256Mi`, réactivation HPA backend `2-5`), Backend (`PubSub` WS, adaptateur `PhotoStorage` Valkey chiffré AES-GCM, tickets WSS + rate-limit partagés), Mobile & Web (génération types OpenAPI puis workspace monorepo si besoin).
- **Complexité & dépendances :** Élevée — à déclencher **uniquement sur métriques réelles** (>500–800 WS concurrents ou besoin SLA zéro-coupure) ; `openapi-typescript` seul est léger et faisable dès Vague 1.
- **Estimation :** `openapi-typescript` = **0,5 j humain / 2 h agent** ; Multi-pod Valkey complet = **5 à 7 jours humain (avec IA)** | **14 à 18 h agent**.
- **Coûts récurrents :** **0 €/mois** sur le VPS K3s existant (dans la limite RAM disponible ; sinon **+10–20 €/mois** si upgrade nœud VPS).
- **Risques sécurité / RGPD / non-régression :** interdiction stricte d'activer RDB/AOF sur Valkey (zéro persistance GPS/photo sur disque) ; tester les race conditions Photo Mystère et la reconnexion multi-pod avant bascule.
- **Priorité recommandée :** **P2 (`openapi-typescript` tôt) / P3 (Valkey multi-pod sur seuil de charge)**.

---

### 4.2 Fonctionnalités à écarter ou reporter (avec justification)

| Idée / Piste analysée | Décision | Justification Produit, Légale, Technique & Coût |
| :--- | :--- | :--- |
| **1. Chat libre complet (messagerie persistante)** | **Écarter** | Doublon perdant face à WhatsApp/iMessage déjà utilisés par le groupe ; distraction en marchant ; impose modération UGC/LCEN/DSA, signalements et stockage DB. Couvert à 90 % par les **pings fermés + micro-votes WS (`IMP-08`)**. |
| **2. Flux social public permanent (« Feed / Instagram des soirées »)** | **Écarter** | Risque juridique droit à l'image (tiers filmés/photographiés en bar sans consentement), coûts de stockage/CDN/modération photos, destruction de l'ADN *privacy-first* privé. |
| **3. GPS en arrière-plan (*Always Location*) ou historique des traces GPS** | **Écarter (Invariant absolu)** | Violation directe de l'ADR-02 / RGPD zéro persistance GPS ; batterie vidée en soirée ; audit store sévère Apple/Google ; risque de surveillance/stalking. |
| **4. Gages alcoolisés, compteurs de verres, « alcootest ludique »** | **Écarter (Invariant légal)** | Rejet App Store (**Guideline 1.4.3**), infraction **Loi Évin** en France, responsabilité civile/pénale. Tout défi/badge doit porter sur l'observation, la ponctualité ou la découverte. |
| **5. Approbation manuelle sans délégation `co_host` ni bascule `open_code`** | **Écarter (Couvert par `IMP-09`)** | Une salle d'attente gérée par une seule personne crée un goulot d'étranglement si l'hôte est en sous-sol. Le mode `manual_approval` par défaut retenu par le propriétaire est sécurisé par la **délégation `co_host`** et les **3 modes configurables (`manual_approval`, `open_code`, `closed`)**. |
| **6. Waze comme option d'itinéraire entre bars** | **Écarter** | Conçu pour la conduite automobile (routage voirie voiture, sans mode piéton). Limiter à **Apple Plans / Google Maps / intent `geo:` (`IMP-04`)** ; réserver Waze/VTC au tiroir voiture/retour. |
| **7. Cagnotte / paiement in-app intégré (Stripe Connect / Wallet)** | **Reporter loin (V3+)** | Conformité lourde DSP2/KYC/AML, gestion litiges et frais (1,5–2,9 %) rejetés face aux virements gratuits **Wero / Lydia / Tricount**. |
| **8. Billetterie B2C frontale concurrente d'HelloAsso / Shotgun** | **Écarter** | Guerre des marges perdue face à HelloAsso (0 %) et Shotgun ; complexité fiscale. Préférer l'interopérabilité (import de codes/QR billets dans `IMP-18`). |
| **9. Réservation de tables / commande au bar in-app** | **Reporter loin** | Marché B2B hyper-fragmenté (POS/caisses hétérogènes) + risque Loi Évin sur la promotion directe de boissons. Prioriser les fiches groupes & événements BDE (`IMP-18`). |
| **10. Serveur de routage Valhalla auto-hébergé dès J0 / Portage Expo Web** | **Reporter** | Valhalla exige 4–16 Go RAM (+15–35 €/mois VPS) alors que les deep links natifs coûtent 0 € et guident mieux ; Expo Web échoue déjà sur les modules natifs (`web-feasibility-001`), Next.js + PR #6 est la bonne trajectoire. |

---

## 5. Matrice Valeur Utilisateur / Effort

| | **Effort Faible (< 3 j humain / ≤ 8 h agent)** | **Effort Moyen à Élevé (3 à 12 j humain / 8 à 30 h agent)** |
| :--- | :--- | :--- |
| **Valeur Utilisateur & Stratégique Très Élevée** | **QUICK WINS PRIORITAIRES**<br>• `IMP-02` Chrono serveur synchronisé (1,5–2,5 j)<br>• `IMP-04a` Navigation piétonne multi-apps (1 j)<br>• `IMP-05` Dépenses 2.0 + Wero + Web (2,5–3,5 j)<br>• `IMP-06` Statuts participants + Rattrapage Express (2–3 j)<br>• `IMP-07` Retour en sécurité 1-tap (2–3 j)<br>• `IMP-12` Carte Souvenir 9:16 & Rituel J+1 (2–3 j) | **PROJETS STRATÉGIQUES STRUCTURANTS**<br>• `IMP-01` Recette `WEB-PILOT-001` & Socle OPS découpé (4–6 j cumulés)<br>• `IMP-09` Contrôle invitations 3 modes + `co_host` (2,5–3,5 j)<br>• `IMP-03` Mode Soirée/Nuit OLED 1-main + WCAG AA (2,5–4 j)<br>• `IMP-11` Organisateur Web complet (8–12 j, en 2 lots)<br>• `IMP-10` PWA Manifest + Cache App-Shell sûr (2–3 j)<br>• `IMP-13` Photo Mystère Web + Podium + Défis (2–5 j)<br>• `IMP-08` Pings fermés & Micro-votes 100 % WS (2,5–4 j) |
| **Valeur Complémentaire / Long Terme** | **GAINS CIBLÉS & DIFFÉRÉS**<br>• `IMP-04b` Tuiles `PMTiles` R2 *(reporté post-validation fond actuel)* (1 j)<br>• `IMP-15` Push salle d'attente *(avec `IMP-16`)* (0,5–1 j)<br>• `IMP-17` Rôles Festifs Actifs (1,5–2 j)<br>• `IMP-20` Mode Éco Batterie <20 % (1–1,5 j)<br>• `IMP-22a` `openapi-typescript` (0,5 j) | **BACKLOG LONG TERME (V2/V3)**<br>• `IMP-16` Notifications Push VAPID + Expo (3–5 j)<br>• `IMP-14` Planif collaborative + `SavedBarathon` (3–4,5 j)<br>• `IMP-19` Universal Links + Claim compte J+1 (2–3 j)<br>• `IMP-21` Parcours Mystère & Météo bar 2h (2,5–3,5 j)<br>• `IMP-18` Mode Festival & BDE Live + Monétisation B2B2C (5–7 j)<br>• `IMP-22b` Valkey multi-pod K3s (5–7 j, sur seuil charge) |

### Synthèse des coûts récurrents incrémentaux (hors VPS K3s existant)
- **Scénario Lancement Public (Monopod + fond carto actuel PR #6 + VAPID auto-hébergé + Sentry Free + Uptime gratuit) :** **0 €/mois** *(ou **0–2 €/mois** lorsque `IMP-04b` `PMTiles` R2 sera activé après validation)*.
- **Scénario avec Staging isolé sur second petit VPS :** **+6 à 12 €/mois**.
- **Scénario Scale avancé (uniquement si >800 WS concurrents + Valhalla dédié) :** **+15 à 35 €/mois**.

---

## 6. Top 10 des améliorations recommandées (ordre arbitré)

1. **`IMP-01` — Recette `WEB-PILOT-001` (PR #6) & Socle OPS découpé (`OPS-K8S-CI-001`, `OPS-PERF-MEASURE-001`, `SEC-WEB-AUTH-001`, `MOB-NAV-FIX-001`) :** valide le pilote web sur téléphones réels, mesure les performances avant d'optimiser, sécurise l'auth web (`HttpOnly` + `ws-ticket`) et corrige la nav mobile.
2. **`IMP-02` (`CHRONO-SYNC-001`) — Chronomètre serveur synchronisé Mobile/Web :** exploite `entered_at`/`left_at` + `+15 min` + `server_time` pour unifier le rythme entre app native et invités web.
3. **`IMP-09` (`INVITE-CONTROL-001`) — Contrôle des invitations à 3 modes (`manual_approval` par défaut, `open_code`, `closed`) & `co_host` :** protège les soirées avant ouverture publique sans bloquer l'hôte grâce à la délégation `co_host`.
4. **`IMP-03` + `IMP-04a` (`UX-NIGHT-NAV-001`) — Mode Soirée/Nuit OLED 1-main, WCAG AA & Navigation piétonne multi-apps :** supprime l'éblouissement nocturne mobile, libère la carte et ajoute Apple Plans / Google Maps / `geo:` *(PMTiles `IMP-04b` reporté après validation du fond carto actuel)*.
5. **`IMP-11` — Interface Organisateur Web complète :** supprime la barrière d'installation App Store côté organisateurs (Lot 1 Création → Lot 2 Pilotage Live).
6. **`IMP-10` — PWA installable & Cache App-Shell sûr :** épinglage écran d'accueil et résilience hors-ligne en sous-sol sur le web.
7. **`IMP-06` — Statuts participants (« Au bar / En route ») & Mode Rattrapage Express :** répond au besoin des retardataires et des participants sans GPS.
8. **`IMP-05` — Dépenses 2.0 (Edit/Delete, WS, Tournée 1-tap, Parité Web, Pont Wero/Lydia) :** ouvre la visibilité et le règlement aux invités web.
9. **`IMP-13` — Activation progressive & Parité Web de Photo Mystère (`PHOTO-001`) :** étend le jeu éphémère chiffré aux invités `/join/[code]` avec podium de soirée.
10. **`IMP-08` + `IMP-12` + `IMP-07` — Pings/Micro-votes 100 % WS, Souvenirs 9:16 J+1 & Retour en sécurité :** boucle complète d'animation live, réengagement sobre et prévention.

---

## 7. Top 5 des Quick Wins

*(Critères : fort impact utilisateur ou conformité, ≤ 3 jours humain avec IA / ≤ 8 h agent, réutilisation maximale, 0 €/mois récurrent.)*

1. **`IMP-02` (`CHRONO-SYNC-001`) — Chronomètre serveur synchronisé Mobile/Web** *(1,5–2,5 j humain | 4–6 h agent | 0 €/mois)* : colonnes `entered_at`/`left_at` et calibrage d'horloge PR #6 déjà codés.
2. **`IMP-04a` — Sélecteur de navigation piétonne multi-apps (Apple Plans / Google Maps / Intent `geo:`)** *(1 j humain | 2–3 h agent | 0 €/mois)* : met fin au verrou Google Maps sur iOS sans attendre `PMTiles`.
3. **`IMP-05` — Dépenses 2.0 (Edit/Delete, WS, Tournée 1-tap, Parité Web, Pont Wero/Lydia)** *(2,5–3,5 j humain | 7–9 h agent | 0 €/mois)* : capitalise sur `BarathonExpense` existant.
4. **`IMP-06` — Statuts participants & Mode Rattrapage Express** *(2–3 j humain | 5–8 h agent | 0 €/mois)* : stocké en RAM `WSManager`, aucun schéma lourd.
5. **`IMP-12` — Carte Souvenir 9:16 client-side & Rituel J+1** *(2–3 j humain | 5–8 h agent | 0 €/mois)* : boucle virale gratuite à partir des données d'étapes déjà existantes.

---

## 8. Roadmap progressive avec dépendances

```mermaid
flowchart LR
    V0A["Vague 0 · Recette PR6 (WEB-PILOT-001)"] --> V1A["Vague 1 · Chrono Sync (CHRONO-SYNC-001)"]
    V0B["Vague 0 · Socle OPS decoupe (K8s/CI, Perf Measure, Sec Web Auth, Mob Nav)"] --> V0C["Vague 0 · Controle 3 modes + co_host (INVITE-CONTROL-001)"]
    V0A --> V0C
    V1A --> V1B["Vague 1 · Mode Nuit OLED et Nav Multi-Apps (IMP-03, IMP-04a)"]
    V0C --> V2A["Vague 2 · Organisateur Web et PWA (IMP-11, IMP-10)"]
    V1B --> V2B["Vague 2 · Statuts, Depenses Web, Photo Web (IMP-06, IMP-05, IMP-13)"]
    V2A --> V2C["Vague 2 · Pings/Votes WS, Souvenirs, Safe Home (IMP-08, IMP-12, IMP-07)"]
    V2B --> V2C
    V2C --> V3["Vague 3 Long Terme · PMTiles si requis, BDE/Festival, Monetisation, Valkey (IMP-04b, IMP-18, IMP-22)"]
```

- **Vague 0 — Pré-ouverture publique (Priorité immédiate) :**
  1. Recette physique et merge `WEB-PILOT-001` (PR #6).
  2. Tâches `OPS` indépendantes : `OPS-K8S-CI-001` (monopod + CI Python 3.11 + staging), `OPS-PERF-MEASURE-001` (mesures réelles `ws.py`/Traefik + Sentry sans GPS), `SEC-WEB-AUTH-001` (cookie `HttpOnly` + `ws-ticket` + `Idempotency-Key` offline), `MOB-NAV-FIX-001` (route `join/[code]` mobile + `RegisterScreen`).
  3. `CHRONO-SYNC-001` (chrono serveur Mobile/Web) et `INVITE-CONTROL-001` (3 modes configurables avec `manual_approval` par défaut + délégation `co_host`).
- **Vague 1 — Expérience Soirée & Accessibilité :**
  Mode Soirée/Nuit OLED 1-main + WCAG AA (`IMP-03`) et Navigation piétonne multi-apps (`IMP-04a`). *(Validation du fond carto actuel avant toute décision sur `PMTiles` `IMP-04b`.)*
- **Vague 2 — Parité Web, Rétention & Viralité :**
  Organisateur Web (`IMP-11`, Création puis Pilotage), PWA installable (`IMP-10`), Rattrapage Express & Statuts (`IMP-06`), Dépenses Web 2.0 (`IMP-05`), Photo Mystère Web (`IMP-13`), Pings/Micro-votes WS (`IMP-08`), Souvenirs 9:16 J+1 (`IMP-12`) et Retour en sécurité (`IMP-07`).
- **Vague 3 — Backlog Long Terme (Post-traction) :**
  `PMTiles` (`IMP-04b`) si le fond actuel atteint ses limites, Soumission Stores (`BACKLOG.md` P0 bis) + Universal Links (`IMP-19`), Mode Festival & BDE Live + Monétisation B2B2C (`IMP-18`), Push VAPID/Expo (`IMP-16`), Planification collaborative (`IMP-14`), et Valkey multi-pod (`IMP-22b`) sur seuil mesuré.

---

## 9. Vision du produit à 3, 6 et 12 mois

- **À 3 mois — « Prêt pour l'ouverture publique et fiable sur le terrain » :**
  `WEB-PILOT-001` est en production, le socle `OPS` est aligné et instrumenté, le chronomètre serveur et les 3 modes d'invitation (`manual_approval` par défaut + `co_host`) sécurisent chaque soirée, et le mode Nuit OLED + navigation multi-apps rendent l'app mobile irréprochable en conditions nocturnes réelles.
- **À 6 mois — « Parité Web complète, PWA et boucle virale » :**
  Les organisateurs créent et pilotent depuis le Web (`HttpOnly` + `ws-ticket`), la PWA offre un accès écran d'accueil fluide, les participants profitent du Rattrapage Express, des statuts, des dépenses web, de Photo Mystère web, des pings/votes WS et des souvenirs J+1.
- **À 12 mois — « Passage à l'échelle & BDE/Monétisation » :**
  Les apps natives sont publiées sur les stores, et les briques du backlog long terme (Mode Festival/BDE sur `PartnerEvent`, monétisation B2B2C/Pass ponctuels conforme Loi Évin, et scalabilité multi-pod Valkey) sont activées sur la base des métriques d'usage réelles.

---

## 10. Recommandations sur les futures tâches & découpage

### 10.1 Principes de découpage recommandés
1. **Lots atomiques et indépendants :** séparer strictement infrastructure/mesure (`OPS-*`), sécurité (`SEC-*`), correctifs mobiles (`MOB-*`) et briques fonctionnelles (`CHRONO-SYNC-001`, `INVITE-CONTROL-001`).
2. **Mesurer avant d'optimiser :** aucune optimisation de cache `ws.py` ou d'architecture multi-pod sans métriques préalables issues de `OPS-PERF-MEASURE-001`.
3. **Double barrière qualité :** `pytest`, `mobile tsc`, `web tsc` + revue RGPD/sécurité + recette physique sur 2 appareils réels (iOS/Android) uniquement pour les lots impactant temps réel, GPS ou cycle de vie.

### 10.2 Les 5 prochaines tâches à lancer (recommandation argumentée)

1. **`WEB-PILOT-001-RECETTE` — Finalisation, recette physique (`G0` + `P1–P7`) et merge de la PR #6** *(0,5–1 j humain · 1–2 h agent)*  
   Clôture le travail déjà prêt sur `feature/web-pilot-001` et valide sur appareils réels le fond cartographique actuel avant tout chantier web ou `PMTiles`.
2. **`CHRONO-SYNC-001` — Chronomètre serveur persistant et synchronisé Mobile / Web** *(1,5–2,5 j humain · 4–6 h agent)*  
   Exploite `BarathonStop.entered_at`/`left_at` + `+15 min` + `server_time` pour livrer le Quick Win n°1 de parité et de synchronisation de soirée.
3. **`INVITE-CONTROL-001` — Contrôle des invitations à 3 modes (`manual_approval` par défaut, `open_code`, `closed`) & délégation `co_host`** *(2,5–3,5 j humain · 7–9 h agent)*  
   Sécurise l'accès aux barathons avant ouverture publique en exploitant `BarathonParticipant.role='co_host'` déjà présent en base.
4. **`OPS-PERF-MEASURE-001` & `OPS-K8S-CI-001` — Mesure de performance & alignement K8s/CI (tâches OPS indépendantes)** *(2–3 j humain · 5–8 h agent)*  
   Instrumente `ws.py`/`WSManager`/Traefik + Sentry sans GPS pour mesurer avant d'optimiser, tout en alignant les manifestes K8s monopod et la CI Python 3.11.
5. **`SEC-WEB-AUTH-001` & `MOB-NAV-FIX-001` — Sécurisation session Web (`HttpOnly` + `ws-ticket`), idempotence offline & correctifs navigation mobile** *(2–3 j humain · 6–8 h agent)*  
   Élimine l'exposition du JWT en `localStorage`/query string WSS, sécurise `offlineSync.service.ts` et résout les anomalies mobiles (`join/[code]` + `RegisterScreen`).
