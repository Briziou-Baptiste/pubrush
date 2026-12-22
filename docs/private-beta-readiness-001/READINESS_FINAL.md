# PubRush — PRIVATE-BETA-READINESS-001 — Finalisation infrastructure

**Base déployée (`main`)** : `f7cd03738d6ff1f10264741b3e29d8a81aaf18ec` (Lots 1–5 terminés, revus et déployés ; recette physique cumulée **38/38 PASS** dont **10/10 Lot 5 iPhone**, Android à qualifier).  
**PR ORS dédiée (fusionnée sur `main`)** : [#28](https://github.com/Briziou-Baptiste/pubrush/pull/28) (`chore/ors-prod-config`, commit de merge `cd132a25240231d26d4c1e504e7181a6f4c33011`).  
**Statut sauvegardes** : image qualifiée, automatisation **activée** (transfert **SSH/tar** via `launchd` `06:00`), **première restauration automatisée validée**, **premier cycle naturel restant à vérifier** (23/12/2026). **Correctifs C1/C2 non encore déployés en production.**  
**Date** : 22 décembre 2026.

---

## 1. Sauvegardes — Réconciliation des preuves du 19 décembre

### Preuves hors dépôt confirmées présentes sur ce Mac (non considérées absentes)
| Emplacement | Fichier | Taille | Mode |
| --- | --- | ---: | --- |
| `~/pubrush-backups/k3s-secrets-encrypt-20261219/` | `k3s-pre-encrypt-20261219T133815Z.tar.gz.enc` | 5 989 056 o | `0600` |
| `~/pubrush-backups/k3s-secrets-encrypt-20261219/` | `k3s-post-encrypt-20261219T133946Z.tar.gz.enc` | 11 503 152 o | `0600` |
| `~/pubrush-backups/k3s-secrets-encrypt-20261219/` | `pubrush-db-pre-d8f42a19c7e3-20261219T123146Z.reenc-202619.sql.gz.enc` | 28 960 o | `0600` |
| `~/Library/Application Support/PubRush/Backups/pre-sec-web-20261217075427/` | `pubrush.pg15.dump.age` (`SHA256SUMS: OK`) | 114 064 o | `0600` |

> Note exacte sur le nom du fichier PostgreSQL du 19/12 : `pubrush-db-pre-d8f42a19c7e3-20261219T123146Z.reenc-20261219.sql.gz.enc`.  
> Révision Alembic live vérifiée en lecture seule : **`d8f42a19c7e3`** (**32 tables**).

### Évaluation des ressources VPS & conséquences sur TradingSimulator
Mesures live (`kubectl top node` / `kubectl top pods -A`) :
- **Nœud `my-vps`** : CPU `295m` (**7 %**), RAM `2 693 Mi` (**69 %** sur ~3,9 Gio).
- **`trading-simulator`** : ~**1 354 Mi** RAM (`trading-backend` 610 Mi, `trading-engine` 497 Mi, `trading-db` 191 Mi, `scalper-measure-collector` 51 Mi, `trading-frontend` 5 Mi).
- **`pubrush`** : ~**189 Mi** RAM (`pubrush-backend` 96 Mi, `pubrush-web` 52 Mi, `pubrush-db` 41 Mi).

**Conséquences** :
- Une tâche de sauvegarde **éphémère** (`CronJob` à `03:30 UTC`, `concurrencyPolicy: Forbid`, `requests: 25m/64Mi`, `limits: 200m/192Mi`, `activeDeadlineSeconds: 300`) ne menace pas `TradingSimulator` (~1,2 Gio de marge disponible).
- Ne jamais lancer de compression lourde multi-cœurs ni de processus résident permanent sur le VPS.
- Modèle durci (C2, non encore déployé en prod) : [postgres-backup-cronjob.example.yaml](./postgres-backup-cronjob.example.yaml) — rétention **7 quotidiennes + 4 hebdomadaires**, exécution séquentielle POSIX (`pg_dump`, `gzip`, `age`, `sha256sum`, `sha256sum -c`) avec publication atomique d’un répertoire-lot complet, nettoyage des résidus `.stage-*`, `hostPath` `type: Directory` (`10001:10001`, `0700`), transfert **SSH/tar** isolé (`launchd` `06:00`) vérifiant exhaustivement `daily` + `weekly` sans écrasement des sauvegardes locales valides. Détails et procédure d’application/repli : [BACKUP_C1_C2_SIMULATION_RESULTS.md](./BACKUP_C1_C2_SIMULATION_RESULTS.md).

### Procédure de sauvegarde PostgreSQL fraîche chiffrée hors VPS + restauration isolée
```bash
# À exécuter sur le Mac après validation humaine (aucune donnée affichée, clé privée hors VPS)
TS="$(date -u +%Y%m%dT%H%M%SZ)"
DEST="$HOME/pubrush-backups/fresh-$TS"
mkdir -p "$DEST" && chmod 700 "$DEST"
kubectl exec -n default deploy/pubrush-db -- pg_dump -U pubrush -d pubrush --format=custom --no-owner --no-acl \
  | gzip -6 | "$HOME/Library/Application Support/PubRush/bin/age-v1.4.0" -r "$PUBRUSH_AGE_RECIPIENT" \
  > "$DEST/pubrush-${TS}.dump.gz.age"
(cd "$DEST" && shasum -a 256 "pubrush-${TS}.dump.gz.age" > SHA256SUMS && shasum -a 256 -c SHA256SUMS)
# Restauration isolée PG 15.18 (--network=none, sans port publié) puis contrôle alembic_version == d8f42a19c7e3 et comptages.
```

### Validité résiduelle des anciens dossiers `photo-001-*` (sans lecture ni affichage de valeurs)
Comparaison booléenne par empreinte SHA-256 contre le Secret live `pubrush-secrets` (`resourceVersion: 5665942`) :

| Clé / Artefact | Présent dans `photo-001-*` (28/10) | Statut vis-à-vis de la production |
| --- | --- | --- |
| `DB_PASSWORD` | Oui | **ACTIF** (`matches_live=True`) |
| `JWT_SECRET_KEY` | Oui | **ACTIF** (`matches_live=True`) |
| `PHOTO_AES_KEY` | Oui | **ACTIF** (`matches_live=True`) |
| `SMTP_PASSWORD` | Oui | **ACTIF** (`matches_live=True`) |
| `SMTP_USER` | Oui | **ACTIF** (`matches_live=True`) |
| `OPENROUTESERVICE_API_KEY` | Non | `live_only` (ajouté après le 28/10) |
| `token.jwt` | Oui (`photo-001-lot2-*`) | **EXPIRÉ** (`exp: 2026-11-04T21:44:31Z`) |

**Archivage chiffré proposé (aucune suppression ni rotation effectuée)** :
```bash
tar -czf - -C "$HOME/Library/Application Support/PubRush/releases" \
  photo-001-20261028T212508Z photo-001-lot2-20261028T214118Z photo-001-review-20261028T205955Z \
  | "$HOME/Library/Application Support/PubRush/bin/age-v1.4.0" -r "$PUBRUSH_AGE_RECIPIENT" \
  > "$HOME/pubrush-backups/archive-photo-001-20261028.tar.gz.age"
chmod 600 "$HOME/pubrush-backups/archive-photo-001-20261028.tar.gz.age"
```
> **Toute suppression des répertoires en clair et toute rotation des 5 clés actives sont soumises à validation humaine explicite.**

---

## 2. Persistance ORS — PR dédiée #28

- **PR** : `https://github.com/Briziou-Baptiste/pubrush/pull/28` (branche `chore/ors-prod-config`, **fusionnée** sur `main` via `cd132a25240231d26d4c1e504e7181a6f4c33011`).
- `pubrush-k8s/pubrush-config.yaml` conserve `OPENROUTESERVICE_ENABLED: "false"` par défaut.
- `pubrush-k8s/production/pubrush-config.yaml` versionne `OPENROUTESERVICE_ENABLED: "true"` (sans clé réelle).
- `pubrush-k8s/backend-deployment.yaml` conserve `configMapKeyRef: pubrush-config` (`OPENROUTESERVICE_ENABLED`) et `secretKeyRef: pubrush-secrets` (`OPENROUTESERVICE_API_KEY`).
- YAML validé ; **aucun `kubectl apply` effectué en production**. Quotas, tests et garanties existantes inchangés.

---

## 3. Spécification technique minimale pour Codex — Option D (Bêta privée)

**Objectif** : permettre l’accès web, PWA et mobile sans dépendance IP tout en gardant la bêta strictement fermée aux invités, `/admin` protégé par IP + auth, et 100 % des mécanismes existants intacts. **Aucun changement Traefik tant que cette spec n’est pas implémentée et validée.**

1. **Backend — Inscription sur invitation uniquement (`backend/app/main.py` `@app.post("/register")`)**
   - Ajouter deux réglages env/ConfigMap (défaut conservateur, sans migration bloquante) :
     - `BETA_INVITE_ONLY` (`bool`, défaut `false` en dev/test, `true` en prod bêta).
     - `BETA_INVITE_CODE` (via Secret `pubrush-secrets`, **ou** table dédiée d’invitations bêta à usage unique / révocables si souhaité — option minimale recommandée : codes hashés SHA-256 en base ou liste révocable gérée en admin).
   - Dans `UserCreate`, ajouter `beta_invite_code: Optional[str] = None`.
   - Quand `BETA_INVITE_ONLY=true` : refuser `POST /register` (`HTTP 403`) si le code est absent, invalide ou révoqué ; utiliser `hmac.compare_digest` et limiter le débit via `auth_limiter` déjà présent.
   - Ne **pas** modifier `/login`, `/api/auth/session`, `/api/auth/logout`, `/api/auth/ws-ticket`, les invitations de barathons ni les 3 modes d’admission (`admissions.py`).

2. **Révocation des accès**
   - Ajouter (ou réutiliser) un indicateur `is_active: bool = True` sur `User` (ou action admin existante de désactivation/suppression `DELETE /me` / suppression admin) + vérification dans `get_current_user` et les upgrades WebSocket (`/ws/me`, `/ws/barathons/{id}`), avec fermeture code `1008` à la révocation.
   - Révocation immédiate d’un code bêta : retrait/désactivation du code côté Secret ou table `beta_invites`.

3. **Frontend web/PWA & mobile**
   - `web/src/app/login/page.tsx` : afficher un champ optionnel/requis « Code d’invitation bêta » dans le formulaire d’inscription (uniquement si actif / renvoyé en erreur 403 explicite).
   - `mobile` : propager le même champ dans l’écran d’inscription mobile (compatible Expo Go).
   - Conserver intégralement : cookies HttpOnly/CSRF, PWA network-only (`sw.js`), chronomètre, GPS, WebSockets.

4. **Traefik (uniquement APRÈS validation du lot Codex ci-dessus)**
   - **Conserver** `pubrush-web-recette` (`ipAllowList`) sur la règle dédiée `/admin`, `/admin/*` et `/api/admin/*` (en complément de l’auth admin `proxy.ts`).
   - **Retirer** `pubrush-web-recette` uniquement des routes membres `/app`, `/login`, `/profile`, `/join`, `/participants` et des routes `/api/*` non-admin + `/api/ws/*`.
   - **Conserver** `stripPrefix`, `ratelimit`, `compress`, `buffering`, `headers` et `observability.accessLogs: false`.

5. **Tests obligatoires**
   - Backend : inscription refusée (403) sans code / code invalide / code révoqué lorsque `BETA_INVITE_ONLY=true` ; acceptée (201) avec code valide ; préservation des 3 modes d’admission et des WS.
   - Web/Chromium : inscription bêta + connexion + création/rejoindre barathon + `/admin` bloqué hors IP autorisée.

---

## 4. Validations humaines restantes

1. **PR #28 (`chore/ors-prod-config`)** : **fusionnée** sur `main` (`cd132a25240231d26d4c1e504e7181a6f4c33011`), sans `kubectl apply` requis immédiat (live déjà à `"true"`).
2. **Automatisation sauvegardes** : image qualifiée, **activées** (SSH/tar), **première restauration automatisée validée**, **premier cycle naturel restant à vérifier** (23/12/2026) ; valider le déploiement en prod des correctifs C1/C2 (voir [BACKUP_C1_C2_SIMULATION_RESULTS.md](./BACKUP_C1_C2_SIMULATION_RESULTS.md)).
3. **`photo-001-*`** : autoriser l’archivage chiffré, puis statuer sur la suppression définitive des 3 dossiers en clair et sur l’opportunité d’une rotation des 5 secrets toujours actifs (`DB_PASSWORD`, `JWT_SECRET_KEY`, `PHOTO_AES_KEY`, `SMTP_PASSWORD`, `SMTP_USER`).
4. **Go pour Codex** : valider la spécification minimale Option D ci-dessus (code bêta unique révocable vs table multi-codes) avant toute implémentation et toute modification Traefik.
5. **Recette physique Android** : qualifier l’installation PWA sur Chrome Android (iPhone **10/10 PASS**, cumulé **38/38 PASS**).
