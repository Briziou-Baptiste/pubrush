# PubRush — PRIVATE-BETA-READINESS-001 — BACKUP-SECURITY

**Date** : 22 décembre 2026  
**Base déployée (`main`)** : `f7cd03738d6ff1f10264741b3e29d8a81aaf18ec` (Alembic `d8f42a19c7e3`, 32 tables)  
**Statut sauvegardes** : image qualifiée, automatisation **activée** (transfert **SSH/tar** via `launchd` `06:00`), **première restauration automatisée validée**, **premier cycle naturel restant à vérifier** (23 décembre 2026). **Correctifs C1/C2 non encore déployés en production.**  
**PR #28 (ORS)** : fusionnée sur `main` (`cd132a25240231d26d4c1e504e7181a6f4c33011`).  
**CI PR #29** : run `51107859600` **`SUCCESS`** (`f0d04c8`), run `51109888430` **`SUCCESS`** (`e9777bd`, C1).  
**Contraintes respectées** : aucune suppression définitive, aucune rotation de secrets, aucun secret affiché, aucune intervention sur TradingSimulator.

---

## 1. Sauvegarde PostgreSQL fraîche, chiffrée, hors VPS & restauration isolée

- **Archive créée (Mac mini hors VPS)** : `~/pubrush-backups/fresh-20261222T160830Z/pubrush-20261222T160830Z.dump.gz.age`
  - Taille : `34 558` octets · Permissions : `0600` (dossier `0700`) · Chiffrement : `age-v1.4.0` post-quantique (`age1pq1...`, clé privée hors VPS sous `~/Library/Application Support/PubRush/Keys/pre-sec-web-20261217075427/pubrush-restore.agekey`).
  - Intégrité : `SHA256SUMS` → **`pubrush-20261222T160830Z.dump.gz.age: OK`**.
- **Restauration isolée vérifiée** (`postgres:15-alpine`, `linux/amd64`, `--network=none`, aucun port publié, deux `tmpfs`, transaction unique, déchiffrement en mémoire uniquement, conteneur supprimé automatiquement) :
  - Durée : **`1 s`** · Concordance live vs restauré : **`EXACT_MATCH=TRUE`**.
  - `alembic` : `d8f42a19c7e3` · `tables` : `32` · `constraints` : `93` · `sequences` : `19`
  - `users` : `47` · `barathons` : `32` · `barathon_stops` : `118` · `barathon_participants` : `62` · `photo_media` : `1`
- **Preuve locale** : `~/pubrush-backups/fresh-20261222T160830Z/VERIFICATION.txt` (`0600`).

---

## 2. Qualification du `CronJob`, transfert vers le Mac mini & indisponibilité

- **Ressources mesurées** (préservation TradingSimulator & PubRush) :
  - `my-vps` : **5–7 % CPU (`220–295m`)**, **69 % RAM (`2 674–2 693 Mi`)**.
  - `trading-simulator` : ~`1 354 Mi` RAM · `pubrush` : ~`189 Mi` RAM.
  - Le modèle corrigé [postgres-backup-cronjob.example.yaml](./postgres-backup-cronjob.example.yaml) tourne à **`03:30 UTC`** (`timeZone: "UTC"`), `concurrencyPolicy: Forbid`, `requests: 25m/64Mi`, `limits: 200m/192Mi`, `activeDeadlineSeconds: 300` : impact négligeable sur `TradingSimulator` et `PubRush`.
  - **Permissions `hostPath` UID `10001`** : Kubernetes n'applique pas `fsGroup` sur `hostPath`. Les répertoires `/var/lib/pubrush-backups/automated`, `daily` et `weekly` doivent être pré-créés en `10001:10001` mode `0700` (`sudo install -d -o 10001 -g 10001 -m 0700 ...`) ; le modèle utilise `type: Directory` pour échouer explicitement si absents.
  - **Pipeline POSIX fiable & lots atomiques (C2)** : étapes séquentielles `pg_dump`, `gzip`, `age`, `sha256sum`, `sha256sum -c` sous `/bin/sh -eu` (pas de dépendance à `pipefail`), fichiers en clair isolés dans un `emptyDir` mémoire (`/tmp`, `64Mi`, suppression immédiate après chaque étape), nettoyage des résidus `.stage-*` au démarrage, publication atomique d'un répertoire-lot complet (`archive + .sha256`) par `mv` unique sur le même système de fichiers, rétention compatible avec les archives plates historiques et les lots atomiques. Voir [BACKUP_C1_C2_SIMULATION_RESULTS.md](./BACKUP_C1_C2_SIMULATION_RESULTS.md).
- **Rétention & alertes** :
  - **7 quotidiennes + 4 hebdomadaires** (dimanche) avec purge automatique des `.dump.gz.age` et `.sha256` excédentaires.
  - **Alerte d’échec** : `trap cleanup EXIT` (nettoyage des répertoires temporaires + notification vers `ALERT_WEBHOOK_URL` si `rc != 0`, Secret `pubrush-backup-secrets`).
  - **Point de qualification à finaliser avant activation** : l’image officielle `postgres@sha256:df7bca00…` ne contient pas `age` ; utiliser soit un initContainer/image dédiée épinglée par digest embarquant `age` + `wget`, soit un job léger en deux étapes (`pg_dump | gzip` vers `emptyDir` puis `age` + `sha256sum`).
- **Transfert sécurisé vers le Mac mini** :
  - Pull planifié (`launchd` sur le Mac mini) via `rsync`/`scp` (clé SSH dédiée en lecture seule, restreinte au répertoire `/var/lib/pubrush-backups/automated` en mode `0700`) → `~/pubrush-backups/automated/` + vérification `shasum -a 256 -c`.
- **Cas où le Mac mini est indisponible** :
  - Les archives **déjà chiffrées** (`age`) restent en tampon sur le VPS (`/var/lib/pubrush-backups/automated/`) avec la rétention 7j / 4 sem. (~< 1 Mo au total, zéro risque disque).
  - La clé privée de déchiffrement reste **absente du VPS**.
  - Au retour du Mac mini, le pull suivant rattrape automatiquement les archives manquantes et vérifie leurs SHA-256.
  - Ajouter une **alerte de fraîcheur** côté Mac mini (`launchd` ou check quotidien : alerte si la dernière archive hors VPS vérifiée date de > 36 h).

---

## 3. Archivage chiffré des 3 dossiers `photo-001-*` & intégrité

- **Archive créée** : `~/pubrush-backups/archive-photo-001-20261028/photo-001-releases-20261028.tar.gz.age`
  - Taille : `124 555` octets · Permissions : `0600` (dossier `0700`) · Chiffrement : `age-v1.4.0`.
  - Intégrité : `SHA256SUMS` → **`photo-001-releases-20261028.tar.gz.age: OK`**.
  - Vérification en mémoire (déchiffrement vers `tar -tzf -`, zéro extraction en clair) : **`72/72` entrées (`INTEGRITY_MATCH=TRUE`)**.
- **Originaux conservés** : les 3 dossiers sous `~/Library/Application Support/PubRush/releases/` n’ont **pas** été supprimés (soumis à validation humaine).

---

## 4. Exposition réelle & stratégie de rotation des secrets (préservation des photos existantes)

### Exposition réelle des dossiers `photo-001-*`
- **Permissions locales strictes** : `drwx------` (`0700`) appartenant exclusivement à `baptistebriziou:staff` (aucun accès groupe/autres). Non versionnés dans Git.
- **Risque résiduel** : tant qu’ils sont présents en clair sur le Mac, toute compromission du compte utilisateur ou d’une sauvegarde Mac non chiffrée exposerait **5/5 secrets toujours actifs** (`DB_PASSWORD`, `JWT_SECRET_KEY`, `PHOTO_AES_KEY`, `SMTP_PASSWORD`, `SMTP_USER`). `OPENROUTESERVICE_API_KEY` est absent (`live_only`) et `token.jwt` est **expiré** (`2026-11-04T21:44:31Z`).

### Stratégie de rotation sans coupure (aucune rotation exécutée)
| Secret | Stratégie recommandée | Impact / Préservation |
| --- | --- | --- |
| `DB_PASSWORD` | Créer nouveau mot de passe sur rôle PG `pubrush`, mettre à jour `pubrush-secrets`, redémarrer `pubrush-backend` (`Recreate`). | Zéro perte de données ; brève reconnexion (< 10 s). |
| `JWT_SECRET_KEY` | Rotation en fenêtre creuse (invalide les sessions web/mobile existantes → reconnexion utilisateur). | Aucune perte de données ; prévenir les testeurs. |
| `SMTP_USER` / `SMTP_PASSWORD` | Révoquer/regénérer le mot de passe d’application chez le fournisseur, mettre à jour `pubrush-secrets`, redémarrer backend. | Zéro impact sur les données existantes. |
| **`PHOTO_AES_KEY`** | **Rotation double-clé impérative** : `photo_storage.py` chiffre en AES-256-GCM (`PRP1` + nonce 12 o + AAD `photo001:v1:{media_uuid}`). **1 ligne `photo_media` existe en base**. Ajouter `PHOTO_AES_KEY_PREV` (lecture seule en fallback sur `InvalidTag`), déployer la nouvelle `PHOTO_AES_KEY` pour les nouveaux chiffrements, rechiffrer l’éventuel média persistant existant (ou confirmer qu’il n’est plus dans le stockage éphémère RAM), vérifier le déchiffrement, puis retirer `PHOTO_AES_KEY_PREV`. | **Capacité de déchiffrement des photos existantes 100 % préservée.** |

---

## 5. Réconciliation de la clôture de l’incident du 19 décembre

- **Preuves hors dépôt présentes et cohérentes** sous `~/pubrush-backups/k3s-secrets-encrypt-20261219/` (`0700` / fichiers `0600`) :
  - `k3s-pre-encrypt-20261219T133815Z.tar.gz.enc` (`5,7 M`) — avant chiffrement K3s.
  - `k3s-post-encrypt-20261219T133946Z.tar.gz.enc` (`11 M`) — après chiffrement K3s.
  - `pubrush-db-pre-d8f42a19c7e3-20261219T123146Z.reenc-202619.sql.gz.enc` (`28 K`) — archive PostgreSQL rechiffrée post-remédiation de clé.
- **Complétée ce jour** par la sauvegarde fraîche chiffrée post-`d8f42a19c7e3` vérifiée en restauration isolée (`EXACT_MATCH=TRUE`, `1 s`) et l’archive chiffrée `photo-001-*` (`72/72` entrées).
- **Seul reliquat de l’incident** : la validation humaine pour supprimer définitivement les 3 dossiers `photo-001-*` en clair (désormais archivés sous chiffrement) et planifier la rotation des 5 secrets actifs.

---

## 6. Finalisation & qualification hors production (22/12)

- **Image de sauvegarde finalisée & épinglée par digest** :
  - `baptistebriziou/pubrush-backup@sha256:3ae2cb4959c90be0067c575dfbb6263e0106ecc81e953590508abbd88cb32cbc`
  - Contenu vérifié : non-root `uid=10001(backup)`, `pg_dump 15.18`, **officiel `age v1.4.0`** (le paquet Alpine `1.2.1` a été détecté et remplacé car incompatible avec la clé post-quantique `age1pq1...`), `curl 8.23.0`.
- **Qualification hors production (100 % PASS)** :
  - Round-trip post-quantique (chiffrement dans le conteneur Linux → déchiffrement sur Mac) : **`PQ_ROUNDTRIP=PASS`**.
  - Rétention sur jeu simulé : 10 quotidiennes → **`DAILY_KEPT=7`**, 6 hebdomadaires → **`WEEKLY_KEPT=4`** (paires `.sha256` nettoyées).
  - Rattrapage après indisponibilité du Mac mini (`rsync` simulé) : **`CATCHUP_DAILY=7`**, **`CATCHUP_WEEKLY=4`**. Tampon VPS < 1 Mo aux volumes actuels (`~35 Ko` × 11 = ~`385 Ko`).
  - Alerte d’échec webhook (listener HTTP local) : **`EXIT_CODE=1`**, **`WEBHOOK_RECEIVED=True`**.
- **Modèle `launchd` Mac mini (C2, non encore déployé)** : [com.pubrush.backup-pull.plist.example](./com.pubrush.backup-pull.plist.example) (`06:00` heure locale, transfert SSH/tar dans un espace temporaire isolé, rejet des archives sans checksum / checksums orphelins / contenus corrompus sur `daily` **et** `weekly`, publication sans écrasement des sauvegardes locales valides, rétention compatible format plat + lots atomiques, alerte de fraîcheur si > 36 h).
- **Correspondance des contenus `photo-001-*` (au-delà du nombre d’entrées)** :
  - Vérification SHA-256 fichier par fichier en mémoire (déchiffrement sans extraction sur disque) : **`CONTENT_SHA256_MATCH=TRUE`**, **`69/69` fichiers (`572 392` octets)** concordants (3 entrées métadonnées macOS `._photo-001-*` ignorées).
- **Clé de restauration** : `~/Library/Application Support/PubRush/Keys/pre-sec-web-20261217075427/pubrush-restore.agekey` (`-rw-------`, `2 089` o, lisible, format `PQ_AGE_V1.4`).
- **Copies résiduelles** : `GIT_TRACKED_SECRETS=NONE`. Seuls les 3 dossiers `drwx------` sous `~/Library/Application Support/PubRush/releases/photo-001-*` contiennent les fichiers en clair.
- **Rotation des secrets** : **aucune rotation systématique engagée** (permissions `0700` locales, aucune exposition Git/externe constatée ; conserver la stratégie double-clé `PHOTO_AES_KEY_PREV` documentée ci-dessus si une rotation est ultérieurement décidée).

---

## 7. Derniers critères de clôture & validations humaines restantes

1. **Incident du 19/12** : techniquement réconcilié (archives pré/post chiffrement K3s + dump PG rechiffré présents + sauvegarde fraîche `d8f42a19c7e3` restaurée `EXACT_MATCH=TRUE` + archive `photo-001-*` vérifiée `69/69` SHA-256). Seule reste la **validation humaine** pour supprimer définitivement les 3 dossiers en clair `photo-001-*`.
2. **Activation automatisation** : valider la création de `pubrush-backup-secrets` (`AGE_RECIPIENT`, `ALERT_WEBHOOK_URL`), l’activation du `CronJob` et le chargement du `launchd` Mac mini (recommander aussi une **2e copie hors Mac** de la clé privée `pubrush-restore.agekey`).
3. **ORS & Bêta privée** : [PR #28](https://github.com/Briziou-Baptiste/pubrush/pull/28) fusionnée sur `main` (`cd132a25240231d26d4c1e504e7181a6f4c33011`) ; donner le Go pour Codex sur Option D.

---

## 8. Suivi PR #29, qualification production & travaux différés (22/12)

- **Alignement horaire DST** : `CronJob` en `timeZone: "UTC"` (`03:30 UTC`, soit `04:30 CET` hiver / `05:30 CEST` été) ; `launchd` `com.pubrush.backup-pull` planifié à **`06:00` heure locale** (marge garantie **+1 h 30 en hiver**, **+30 min en été**).
- **Statut CI PR #29** : run `51107859600` **`SUCCESS`** (`f0d04c8`), run `51109888430` **`SUCCESS`** (`e9777bd`, C1). Correctif C2 poussé ensuite sur la même PR.
- **Résultats de simulations & procédure d’application/repli** : voir [BACKUP_C1_C2_SIMULATION_RESULTS.md](./BACKUP_C1_C2_SIMULATION_RESULTS.md).
- **Comparaison lecture seule avec la production (22/12 — correctifs C1/C2 non encore déployés)** :
  1. **Propagation d’erreurs `pg_dump | gzip | age`** : **AFFECTE la production** (le `CronJob` live `pubrush-db-backup`, `resourceVersion: 5756086`, utilise encore le pipeline direct sous `/bin/sh -eu` sans staging).
  2. **Permissions `hostPath` UID `10001`** : **Non bloquant en l’état sur le VPS actuel** (`/var/lib/pubrush-backups/automated`, `daily` et `weekly` sont déjà `drwx------ 10001:10001`), **mais** le `CronJob` live utilise encore `type: DirectoryOrCreate` (risque `root:root 0755` sur un nouveau nœud).
  3. **Vérification SHA-256 `weekly` côté Mac (`launchd`)** : **AFFECTE la production** (`~/Library/LaunchAgents/com.pubrush.backup-pull.plist` ne vérifie actuellement que `$DEST/daily/*.sha256` et n’utilise pas de fichier temporaire pour propager l’erreur `ssh`).
  4. **Écart `timeZone`** : le `CronJob` live n’a pas `timeZone: "UTC"` explicite (contrairement au modèle).
- **Contrôle du premier cycle naturel (23 décembre 2026)** :
  - `03:30 UTC` (`04:30 CET`) : vérifier le Job planifié `pubrush-db-backup-*` (`kubectl get jobs -n default`).
  - `06:00 CET` : vérifier la réception sur le Mac mini (`ls -la ~/pubrush-backups/automated/daily/` et `pull.log` / `pull.err.log`).
- **Travaux différés (hors périmètre immédiat)** :
  - **Alertes Telegram** : mutualisation avec le canal existant (sans modification de TradingSimulator) pour notifier échecs et absence de sauvegarde récente (> 36 h).
  - **Seconde copie externe de la clé privée** (`pubrush-restore.agekey`) : sauvegarde hors Mac (support USB/SSD APFS chiffré ou gestionnaire de mots de passe), **jamais sur le VPS**.
