# PubRush — État Réel du Projet

**Vérifié le :** 14 décembre 2026 *(clôture `VPS-RESOURCE-OPTIMIZATION-005` après fusion PR #14 sur `main` `1502623`)*.

## 1. Git & Intégrations Consolidées sur `main`
- **`origin/main`** : consolidé sur `1502623` (post-fusion PR #14 `VPS-RESOURCE-OPTIMIZATION-004`), incluant :
  - **PR #10 (`70b1712`)** : CI/CD Python `3.11` + gating Expo Preview + tests scripts monopod.
  - **PR #11 (`b389e40`)** : mise à niveau sécurité Next.js `16.4.6`.
  - **PR #13 (`bd07d20`, HEAD `770b1bd`)** : bascule explicite et réversible `PAUSE_AUTO_EAS_PREVIEW` dans `.github/scripts/check_mobile_deploy.py` et `.github/workflows/deploy.yml` — **variable GitHub Actions `PAUSE_AUTO_EAS_PREVIEW=true` active**.
  - **PR #6 (`d578643`, qualifiée `82f59d8`)** : `WEB-PILOT-001` — pilote invité web (`/join`, `/join/[code]`, MapLibre OpenFreeMap Dark, GPS monotone C4) + architecture WSS sérialisée et bornée (`WSManager` : 1 écrivain/socket, file max `64`, plafond `1 024` connexions, délai `2 s`, révocation effective sur transport bloqué).
  - **PR #8 (`690e5d9`, qualifiée `273f0e3`)** : `CHRONO-SYNC-001` / `WEB-TIMER-SYNC-001` — chronomètre partagé serveur persistant (migration Alembic additive `d5a4a8f4e671`), modal mobile `ActiveParticipantsModal`, rollback monopod non destructif (`--keep-migration`) et harnais E2E Docker isolé (`docs/web-pilot-001/run-e2e.sh`).
- **Travail local (`fix/chrono-stable`)** : dépôt principal local conservé intact (`4d2c62c` + modifications locales non suivies/non commitées préservées).

## 2. Validations Acquises (Code `main`)
- **CI GitHub Actions post-fusion (`main`)** :
  - Post-PR #6 (`d578643`, run `49167018042`) et post-PR #8 (`690e5d9`, run `49167383004`) : **4/4 jobs de validation `success`** (`Backend Tests & Deployment Invariants`, `Mobile TypeScript Check`, `Web TypeScript Check`, `Detect Mobile Delivery Eligibility`) et `Expo Preview Test Publication` **`skipped`** (`should_deploy_mobile=false`, `decision=auto_eas_preview_paused`).
- **Backend (`backend/`)** : Python 3.11, FastAPI `0.128.8`, SQLAlchemy `2.0.48`, Alembic `1.16.5` (head `d5a4a8f4e671`), Psycopg `3.2.13`.
  - WSS validé sur `uvicorn.Server` réel + backpressure TCP (`SO_RCVBUF=4096`) : écrivain unique, ordre/coalescence `UPDATE`/`EXPIRED`/`BARATHON_STOPPED`, saturation `1013`, plafond `1 024` (1 025e rejetée), révocation `< 0.5 s` sans `PONG`/commande post-invalidation, réconciliation REST et zéro fuite.
  - Suites PostgreSQL réelles (`test_postgres_real_integration.py`, `test_photo_alembic.py`, `test_photo_adversarial_pg.py`) : **21/21 PASS** sur PR #6 (`b1c2d3e4f5a6`) et PR #8 (`d5a4a8f4e671`) ; gardes E2E (`test_e2e_qualification_guards.py`) : **79/79 PASS**.
  - GPS : aucune persistance SQL, diffusion RAM éphémère (TTL 60 s). Photo Mystère (`PHOTO-001`) : **OFF en prod** (`PHOTO_MYSTERY_ENABLED=false`).
- **Mobile (`mobile/`)** : Expo SDK 58 (`^58.0.0`), RN `0.88.0`, React `19.3.0`, Expo Router `~58.0.26`, `@pubrush-tester/mobile`. `npx tsc --noEmit` : **0 erreur** ; `node --test tests/*.test.cjs` : **158/158 PASS** (dont `ux-nav-001` et `active-revocation-and-timer`).
- **Web (`web/`)** : Next.js `16.4.6` (`output: "standalone"`), React `19.2.4` — `npx tsc --noEmit` : **0 erreur** ; `node --test tests/*.test.cjs` : **30/30 PASS** (dont proxy réseau loopback `recette-proxy.test.cjs`).
- **E2E Docker isolé (`bash docs/web-pilot-001/run-e2e.sh`)** : **PASS** (`exit 0`, `--network none`, `--read-only`, PostgreSQL 15 Unix socket + Chromium headless, prévol d'identité API/SQL positif, Scénarios 1/2/3, rédaction secrets proxy, 0 colonne GPS, 0 image résiduelle).
- **Recettes physiques propriétaire (historiques acquises)** : PR #6 (`WEB-PILOT-001`) et PR #8 (`WEB-TIMER-SYNC-001`) — **PASS**.

## 3. Production Actuelle & Clôture Infrastructure (`VPS-RESOURCE-OPTIMIZATION-002..005`)
- **Backend & Migration déployés (`bf938c2`, `d5a4a8f4e671`)** : `pubrush-backend` **1/1 Ready** (`Recreate`, HPA `1/1`, `baptistebriziou/pubrush-backend@sha256:0bb32ede8b9f0d789c342b4e67b4b9fac106260a4df446b818dbdeb46122985a`), `pubrush-db` **1/1 Ready** (`postgres:15-alpine`, Alembic `d5a4a8f4e671`), `pubrush-web` **1/1 Ready** (`baptistebriziou/pubrush-web@sha256:41e1c1fa...`, pilote web maintenu privé `/join` → `404`, `/delete-account` → `200`).
- **EAS Preview actif** : `Build #116` (`bf938c2`, `PAUSE_AUTO_EAS_PREVIEW=false`, iOS groupe `5810b15a-060a-4bd9-af12-d49d546d936b`, Android groupe `db5d89b4-7b1e-4c12-bc11-96c2b67038c8`).
- **Alignement manifestes Git (`pubrush-k8s/`)** : `backend-deployment.yaml` aligné en monopod `1` / `Recreate`, `web-deployment.yaml` aligné à `1` réplica, `hpa.yaml` verrouillé à `1/1` pour backend et web.
- **Simplification VPS (`VPS-RESOURCE-OPTIMIZATION-002/003`, 14 déc. 2026)** :
  - Désinstallation de la stack Helm `monitoring` (`prometheus`, `prometheus-node-exporter`, `grafana`, `loki`, `loki-promtail`) et arrêt de `docker`/`containerd` hôte (données Docker conservées). Note : `helm uninstall` a supprimé automatiquement les 2 PVC Helm `grafana` et `prometheus-server` (sans annotation `keep`), après archivage local préalable hors dépôt des manifests/values, `grafana.db`/dashboards JSON et logs Loki (14 j) ; les PVC applicatifs sont intacts.
  - Remplacement par `sysstat` (historique 14 j, `0 MiB` résident) + timer systemd `vps-monitor.timer` (alertes Telegram dédupliquées avec rétablissement).
  - **Gain RAM mesuré & limites résiduelles** : `MemAvailable` ramené au-dessus de `1 050 MiB` sur le VPS partagé (4 vCPU / 4 Go RAM) ; limites résiduelles : monopod `WSManager` en RAM (`1/1`), perte de l'historique Prometheus/Grafana en cluster (compensée par `sysstat` 14 j + archives locales hors dépôt) et pilote web public maintenu confiné (`/join` → `404`).
- **Abandon du déploiement privé Tailscale (`VPS-RESOURCE-OPTIMIZATION-004`, 14 déc. 2026)** : arbitrage propriétaire actant l'hébergement intégral de PubRush sur le VPS sans dépendance applicative à Tailscale (`web-private.yaml` et proxy Nginx temporaire retirés de PR #14).
- **Vérification journalisation JWT WSS (`bf938c2`)** : test isolé sur `uvicorn` (niveaux `info` et `debug`, jetons factices) — **aucune fuite dans les logs backend** (`SensitiveDataFilter` dans `backend/app/core/logging_filter.py` masque `token=` et `token%3D` en `[REDACTED]`) ; le risque structurel résiduel (query string `?token=` côté proxies/historique) reste couvert par `SEC-WEB-AUTH-001`.
- **Rollback documenté** : voir [docs/web-pilot-001/QUALIFICATION_FINAL.md](web-pilot-001/QUALIFICATION_FINAL.md) — K3s `./pubrush-k8s/monopod/rollback-backend.sh --image <digest> --keep-migration` (sans `alembic downgrade`) ; EAS `eas update:republish --group <id> --destination-branch preview --non-interactive`.

## 4. Prérequis Déploiement Définitif & Pré-ouverture Publique
1. **Prochaine priorité produit** : **`INVITE-CONTROL-001`** (contrôle des invitations à 3 modes + rôle `co_host`).
2. **Objectif de déploiement web définitif** : déploiement sur **`pubrush.com` via Traefik**, **sans Tailscale ni proxy temporaire**, sous réserve des prérequis techniques relevés lors de la revue PR #14 :
   - **Probes** : ne pas écouter exclusivement sur `127.0.0.1` si les probes kubelet `httpGet` ciblent l'IP du pod (éviter tout `host: 127.0.0.1` trompeur).
   - **Routage** : concevoir un routage définitif propre sans réécriture fragile `/api-proxy/` ni contournement ad-hoc, avec confinement explicite des routes internes/docs.
   - **Origin** : ne pas effacer aveuglément l'en-tête `Origin` en proxy ; gérer proprement `ALLOWED_ORIGINS` / same-origin pour REST et WebSocket.
   - **Forwarded headers** : ne pas écraser inconditionnellement `X-Forwarded-Proto` / `Host` / `X-Forwarded-For` sans chaîne de confiance explicite (Ingress Traefik + `--forwarded-allow-ips` borné).
3. **Prérequis sécurité avant ouverture publique du web** : `SEC-WEB-AUTH-001` (cookie `HttpOnly` + ticket WSS court, éliminant le passage de JWT en query string) et `INVITE-CONTROL-001` (roadmap : [docs/product-roadmap-001/REPORT.md](product-roadmap-001/REPORT.md)).
