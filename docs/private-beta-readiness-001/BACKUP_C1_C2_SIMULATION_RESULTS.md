# Résultats de qualification C1 / C2 & procédure d’application/repli

**Date** : 22 décembre 2026  
**Périmètre** : scripts réels extraits de [`postgres-backup-cronjob.example.yaml`](./postgres-backup-cronjob.example.yaml) et [`com.pubrush.backup-pull.plist.example`](./com.pubrush.backup-pull.plist.example).  
**Nature** : simulations locales non sensibles (aucun secret, aucune donnée utilisateur, aucune modification de production).

---

## 1. Résultats des simulations C1 (HEAD `e9777bd`, CI run `51109888430` `SUCCESS`)

| Scénario | Résultat | Détails |
| --- | --- | --- |
| Syntaxe YAML CronJob + plist `06:00` | `PASS` | `timeZone: "UTC"`, `hostPath.type: Directory` |
| Échec `pg_dump` | `PASS` | `rc=1`, `daily=0`, `tmp=0` |
| Échec `gzip` | `PASS` | `rc=1`, `daily=0`, `tmp=0` |
| Échec `age` | `PASS` | `rc=1`, `daily=0`, `tmp=0` |
| Exécution nominale | `PASS` | `rc=0`, archive + `.sha256` publiés, `tmp=0` |
| Archive hebdomadaire corrompue | `PASS` | `rc=1`, détecté par `shasum -a 256 -c` |
| Répertoire non inscriptible (`0500`) | `PASS` | `rc=1`, `daily=0` |

---

## 2. Résultats des simulations C2 (lots atomiques + transfert Mac isolé)

| Scénario | Résultat | Détails |
| --- | --- | --- |
| Échec `pg_dump` (lot atomique) | `PASS` | `rc=1`, `published=0`, `tmp=0` |
| Échec `gzip` (lot atomique) | `PASS` | `rc=1`, `published=0`, `tmp=0` |
| Échec `age` (lot atomique) | `PASS` | `rc=1`, `published=0`, `tmp=0` |
| Reprise après interruption (`.stage-*` résiduel) + rétention mixte | `PASS` | `stale_cleaned=1`, `bundles=1`, `flat_kept=6`, `total_logical=7` |
| Archive plate sans checksum | `PASS` | Rejeté (`MISSING_SHA256`), `local_preserved=True` |
| Checksum orphelin sans archive | `PASS` | Rejeté (`ORPHAN_SHA256`), `local_preserved=True` |
| Lot hebdomadaire corrompu | `PASS` | Rejeté par `shasum -a 256 -c`, `local_preserved=True` |
| Transfert SSH interrompu (`rc=255`) & `tar` tronqué | `PASS` | Rejetés, `local_preserved=True`, `tmp_cleaned=True` |
| Pull valide mixte (historique plat + lots atomiques `daily`/`weekly`) | `PASS` | `hist_kept=True`, `daily_bundle=True`, `weekly_bundle=True` |
| Bornes mémoire / stockage | `PASS` | `emptyDir=64Mi_Memory`, `limit=192Mi`, `rm -f` immédiat après chaque étape |

---

## 3. Analyse des limites mémoire et stockage

- **Volume actuel de la base** : brut ~`150 Ko`, `gzip -6` ~`35 Ko`, `age` ~`35 Ko`.
- **Tampon en clair (`/tmp`)** : `emptyDir` avec `medium: Memory` et `sizeLimit: 64Mi` (supprime immédiatement `RAW_DUMP` après `gzip` et `GZ_DUMP` après `age` pour limiter le pic mémoire).
- **Limite conteneur** : `resources.limits.memory: 192Mi` (le `tmpfs` `emptyDir` est imputé à la mémoire du cgroup du pod ; `192Mi` laisse > `120Mi` de marge pour `pg_dump`, `gzip` et `age`).
- **Seuil d’évolution** : si la base brute dépasse `32Mo`, augmenter `sizeLimit` (ex. `128Mi`) et `resources.limits.memory` (ex. `256Mi–384Mi`).
- **Stockage `hostPath` VPS** : tampon de 7 quotidiennes + 4 hebdomadaires ≈ `< 1 Mo` aux volumes actuels (même format plat ou lot).

---

## 4. Procédure d’application et de repli (préservation des archives existantes)

> **À exécuter uniquement après validation humaine explicite (non appliqué à ce jour).**

### Application (VPS puis Mac)
1. **Sauvegarder l’état live actuel** (sans toucher aux archives) :
   ```bash
   kubectl get cronjob pubrush-db-backup -n default -o yaml > ~/pubrush-cronjob-pre-c2.yaml
   cp ~/Library/LaunchAgents/com.pubrush.backup-pull.plist ~/pubrush-launchd-pre-c2.plist
   ```
2. **Vérifier les permissions `hostPath` sur le VPS** (ne jamais utiliser `chmod 777`) :
   ```bash
   ls -ld /var/lib/pubrush-backups/automated /var/lib/pubrush-backups/automated/daily /var/lib/pubrush-backups/automated/weekly
   # Attendu : drwx------ 10001 10001 (sinon: sudo install -d -o 10001 -g 10001 -m 0700 ...)
   ```
3. **Appliquer le `CronJob` C2** :
   ```bash
   kubectl apply -f docs/private-beta-readiness-001/postgres-backup-cronjob.example.yaml
   ```
4. **Déclencher un job ponctuel de contrôle et vérifier le lot atomique** :
   ```bash
   kubectl create job --from=cronjob/pubrush-db-backup pubrush-db-backup-c2-check -n default
   kubectl wait --for=condition=complete job/pubrush-db-backup-c2-check -n default --timeout=120s
   ```
5. **Recharger le `launchd` Mac** :
   ```bash
   cp docs/private-beta-readiness-001/com.pubrush.backup-pull.plist.example ~/Library/LaunchAgents/com.pubrush.backup-pull.plist
   launchctl bootout gui/$(id -u)/com.pubrush.backup-pull 2>/dev/null || true
   launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.pubrush.backup-pull.plist
   ```

### Repli (rollback sans perte d’archives)
1. **Suspendre/arrêter les exécutions actives** :
   - VPS : `kubectl patch cronjob pubrush-db-backup -n default -p '{"spec":{"suspend":true}}'` et attendre la fin (ou vérifier l’absence) de tout pod `pubrush-db-backup-*` (`kubectl get pods -n default -l job-name`).
   - Mac : `launchctl bootout gui/$(id -u)/com.pubrush.backup-pull 2>/dev/null || true`.
2. **Protéger et restaurer les configurations** :
   - VPS : `kubectl apply -f ~/pubrush-cronjob-pre-c2.yaml` (laisser `suspend: true` jusqu’à vérification des droits `0700` et de l’absence de `.backup.lock`).
   - Mac : restaurer `~/pubrush-launchd-pre-c2.plist` puis recharger via `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.pubrush.backup-pull.plist`.
3. **Compatibilité des formats** : les archives historiques plates (`*.dump.gz.age`) et les lots atomiques (`pubrush-<TS>/*.dump.gz.age`) coexistent sans migration ni suppression.

### Récupération sécurisée des verrous résiduels (fail-closed)
- **VPS (`/var/lib/pubrush-backups/automated/.backup.lock`)** :
  1. Vérifier qu’**aucun** pod `pubrush-db-backup` ne tourne (`kubectl get pods -n default -o name | grep pubrush-db-backup`).
  2. Vérifier la date du verrou (`ls -ld /var/lib/pubrush-backups/automated/.backup.lock`).
  3. Supprimer uniquement le verrou vide : `sudo rmdir /var/lib/pubrush-backups/automated/.backup.lock`.
- **Mac (`~/pubrush-backups/automated/.pull.lock`)** :
  1. Vérifier qu’**aucun** processus `backup-pull` / `tar` / `ssh` vers le VPS ne tourne (`ps aux | grep pubrush-backups`).
  2. Vérifier `~/pubrush-backups/automated/last-pull-status.txt` et `pull.err.log`.
  3. Supprimer uniquement le verrou vide : `rmdir ~/pubrush-backups/automated/.pull.lock`.

---

## 5. Résultats C3 convergence (architecture simplifiée & tests reproductibles)

Suite reproductible versionnée : [`tests/test_backup_invariants.py`](./tests/test_backup_invariants.py) (`python3 -m unittest docs/private-beta-readiness-001/tests/test_backup_invariants.py -v`).

| Scénario C3 | Résultat | Preuve |
| --- | --- | --- |
| Exclusion mutuelle VPS (`.backup.lock`, jobs planifiés & manuels) | `PASS` | `LOCK_HELD_BY_ANOTHER_RUN`, `.stage-*` actif préservé |
| Exclusion mutuelle Mac (`.pull.lock`) | `PASS` | `PULL_LOCK_HELD`, fail-closed |
| Collision VPS identique (idempotence) | `PASS` | `rc=0`, aucun sous-répertoire imbriqué |
| Collision VPS divergente | `PASS` | `BUNDLE_COLLISION_DIVERGENT`, contenu existant préservé |
| Collision Mac divergente | `PASS` | `BUNDLE_COLLISION_DIVERGENT`, lot local valide préservé |
| Rétention VPS par horodatage réel (`YYYYMMDDTHHMMSSZ`, ignore `mtime`) | `PASS` | `20261210` purgé malgré `mtime` artificiellement récent, `20261222` conservé |
| Préservation des archives plates historiques Mac + import en lot | `PASS` | archive plate historique intacte malgré > 7 lots récents |
| Saturation simulée stockage temporaire (`ENOSPC` sur `gzip`) | `PASS` | `rc=1`, `daily=0`, `tmp=0`, verrou libéré |
| Reprise après `SIGKILL` (verrou + `.stage-*` résiduels) | `PASS` | bloqué fail-closed tant que `.backup.lock` présent ; reprise propre après vérification manuelle et `rmdir` |

### Défaut corrigé pendant l'auto-revue C3
- En POSIX `/bin/sh`, les variables de fonction sont globales : `publish_bundle` écrasait `src` / `dst` de `import_tree` (seul 1 lot sur 7 était importé). Variables renommées (`pb_src`/`pb_dst`/`pb_name`, `imp_src`/`imp_dst`) et régression couverte par `test_mac_pull_preserves_historical_flat_and_imports_as_bundle`.

### Limites configurées vs comportements réellement démontrés
- **Limites configurées (K8s)** : `emptyDir` mémoire `sizeLimit: 64Mi`, `resources.limits.memory: 192Mi`, `activeDeadlineSeconds: 300`, `concurrencyPolicy: Forbid`.
- **Comportements démontrés localement** : suppression immédiate de `RAW_DUMP` / `GZ_DUMP`, échec propre sur `ENOSPC` simulé, verrouillage fail-closed sur exécution concurrente et `SIGKILL`, publication atomique sans imbrication ni écrasement, rétention par horodatage réel. Le déclenchement réel d’un OOMKill cgroup K3s reste un comportement plateforme non provoqué en production.

---

## 6. Résultats C4 finalization (2 P1 résolus & intégration CI)

- **Suite CI intégrée** : `.github/workflows/deploy.yml` exécute `python3 -m unittest discover -s docs/private-beta-readiness-001/tests -v` dans `Backend Tests & Deployment Invariants`.
- **P1 #1 — Purge VPS récupérable** : journal persistant `/backups/.prune-intent` écrit avant la suppression des anciennes paires plates et complété automatiquement au démarrage suivant sous `.backup.lock` (sans supprimer d'archive valide).
- **P1 #2 — Signal d'échec & fraîcheur indépendants** : contrôle de fraîcheur (`> 36 h`), écriture atomique de `~/pubrush-backups/automated/last-pull-status.txt` (`0600`) et ligne `[PubRush] ALERT:` sur stderr exécutés dans `trap cleanup EXIT`, même si `.pull.lock` est présent ou le transfert échoue (sans dépendance Telegram).
- **Tests C4 ajoutés** :
  - `test_vps_prune_intent_recovers_after_interrupted_deletion`
  - `test_mac_stale_lock_failure_detected_and_recovered`
  - `test_mac_stale_backup_detected_despite_blocked_transfer`
  - `test_rollback_preserves_historical_and_bundle_archives`

### Correctif final du journal de rétention

- Le journal est écrit dans `.prune-intent.tmp` et publié par renommage atomique sur le même système de fichiers, sous le verrou VPS. Un fichier temporaire résiduel est ignoré et retiré au démarrage.
- La reprise exige un journal de deux lignes exactes, désignant une archive plate quotidienne ou hebdomadaire et son checksum associé. Un journal publié incomplet ou invalide reste en place, provoque l'échec explicite `INVALID_PRUNE_INTENT` et ne déclenche aucune suppression d'archive. Après arrêt des sauvegardes et vérification manuelle des paires, isoler le journal invalide avant de reprendre.
- Régressions couvertes : `test_vps_incomplete_or_invalid_prune_intent_preserves_archives` et `test_vps_interrupted_prune_journal_publication_is_safe_to_retry` (interruption avant renommage, préservation de la paire, reprise de la rétention).
