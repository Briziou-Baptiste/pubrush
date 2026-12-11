# PubRush — Registre des Décisions d'Architecture (ADR)

- **ADR-01 — Monorepo** : Regrouper `backend/`, `mobile/`, `web/` et `pubrush-k8s/` dans un seul dépôt pour garder les contrats API/WebSocket, les migrations et la CI synchronisés.
- **ADR-02 — Confidentialité & GPS Éphémère** : Ne jamais persister les positions GPS utilisateurs en base ou stockage local persistant. Diffusion exclusive en RAM via WebSockets pendant un barathon `started` avec expiration à 60 s.
- **ADR-03 — Stack Backend Python 3.11 / FastAPI / SQLAlchemy 2.0 / Psycopg 3** : API asynchrone typée, validation Pydantic v2 et migrations Alembic additives.
- **ADR-04 — Expo SDK 58 & EAS Update `preview`** : Mobile unifié iOS/Android sur Expo SDK 58 (`expo-router`, RN `0.88`). Livraison des tests sans Metro/Mac vers `@pubrush-tester/mobile` sur la branche EAS `preview`.
- **ADR-05 — Next.js 16 Standalone (`output: "standalone"`)** : Réduit l'image Docker web (< 180 Mo, utilisateur `nextjs` UID 1001) et héberge portail, `/delete-account`, `/photo-capture`, `/join` et `/admin`.
- **ADR-06 — Traefik v3 & Conteneurs Non-Root** : Terminaison TLS Let's Encrypt, middlewares rate-limit/sécurité Traefik v3 et exécution non-root obligatoire (`pubrush` UID 10000, `nextjs` UID 1001).
- **ADR-07 — État en RAM & Mode Monopod `1/1` avant Redis** : `ConnectionManager` et `InMemoryRateLimiter` restent en mémoire vive avec déploiement backend `1/1` (`Recreate` via `pubrush-k8s/monopod/`) pour éviter la désynchronisation inter-pods jusqu'au passage à Redis Pub/Sub.
- **ADR-08 — Séparation CI / EAS Preview vs Déploiement K8s** : `.github/workflows/deploy.yml` valide les PR/push `main` et publie uniquement l'OTA EAS `preview` sur push `main` ; aucune mutation K8s automatique depuis `main` (PR #1 `2cf3c8a`, PR #4 `27518b5`).
- **ADR-09 — Photo Mystère Isolée & Chiffrée en RAM** : Fonctionnalité activable par `PHOTO_MYSTERY_ENABLED` / `PHOTO_MYSTERY_ALLOWLIST`, réservée aux membres non invités (`is_guest=false`), stockage `/tmp` chiffré en RAM avec purge automatique.
