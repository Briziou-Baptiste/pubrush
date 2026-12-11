# PubRush — CONTEXT-OPTIMIZATION-001

**Date :** 11 décembre 2026  
**Base Git :** `origin/main` = `4d2c62cf995d1f8a01951b15782c442cb9cc7484`  
**Branche dédiée :** `docs/context-optimization-001`  
**Verdict :** **`PARTIAL`** *(architecture documentaire optimisée, validée et mesurée sur Antigravity ; ré-évaluation Codex post-optimisation bloquée par la limite de quota ChatGPT jusqu'à 14h50 et réglages globaux/plugins laissés intacts en attente d'accord explicite)*.

---

## 1. Inventaire et Volume du Contexte (Avant / Après)

### A. Contexte dépôt versionné (`origin/main` vs `docs/context-optimization-001`)

> Méthode : tailles mesurées exactement en octets (`os.path.getsize`) ; estimations en tokens notées `~B/4` (estimations simples, distinctes des tokens API mesurés en §6).

| Catégorie / Fichier | Avant (B) | Après (B) | Est. tok Avant | Est. tok Après | Delta | Chargement |
|---|---:|---:|---:|---:|---:|---|
| `AGENTS.md` | 2 663 | 2 193 | ~665 | ~548 | **-17,6 %** | Auto (Codex + Antigravity racine) |
| `GEMINI.md` | 1 303 | 558 | ~325 | ~139 | **-57,2 %** | Auto (Antigravity racine + Gemini CLI) |
| **Total racine auto-chargé (Antigravity)** | **3 966** | **2 751** | **~991** | **~687** | **-30,6 %** | Inconditionnel à chaque tour racine |
| `docs/CURRENT_STATE.md` | 9 336 | 4 155 | ~2 334 | ~1 038 | **-55,5 %** | À la demande (avant : quasi-forcé) |
| `docs/PROJECT.md` | 6 311 | 2 952 | ~1 577 | ~738 | **-53,2 %** | À la demande |
| `docs/DECISIONS.md` | 3 205 | 2 098 | ~801 | ~524 | **-34,5 %** | À la demande |
| `docs/BACKLOG.md` | 5 569 | 1 915 | ~1 392 | ~478 | **-65,6 %** | À la demande |
| `docs/INDEX.md` | 0 | 2 524 | 0 | ~631 | NEW | À la demande (routage par tâche) |
| `README.md` | 2 670 | 1 858 | ~667 | ~464 | **-30,4 %** | À la demande |
| `backend/README.md` | 1 209 | 508 | ~302 | ~127 | **-58,0 %** | À la demande |
| `mobile/README.md` | 1 099 | 756 | ~274 | ~189 | **-31,2 %** | À la demande |
| `web/README.md` | 1 450 | 665 | ~362 | ~166 | **-54,1 %** | À la demande |
| `.agents/skills/pubrush-security-review/SKILL.md` | 0 | 1 683 | 0 | ~420 | NEW | Progressive disclosure (~140 B frontmatter) |
| `.agents/skills/pubrush-release-prep/SKILL.md` | 0 | 1 887 | 0 | ~471 | NEW | Progressive disclosure (~140 B frontmatter) |
| `web/AGENTS.md` + `web/CLAUDE.md` | 690 | 690 | ~172 | ~172 | 0 % | Conditionnel (CWD `web/`) / manuel |
| `docs/store/*.md` (5 fichiers) | 8 654 | 8 654 | ~2 163 | ~2 163 | 0 % | À la demande (soumission stores) |
| Archives historiques conservées (`docs/photo-001/*.md` + `bugfix-018`, `hotfix-010`, `places-*`, `ux-*`, `PROTOCOLE_*`) | 266 490 | 266 490 | ~66 622 | ~66 622 | 0 % | À la demande uniquement *(85,5 % des `.md` d'origine)* |
| **Sous-total fichiers actifs modifiés/créés** *(hors archives & rapport)* | **34 815** | **23 752** | **~8 703** | **~5 938** | **-31,8 %** | — |

### B. Contexte global machine & configurations inaccessibles / non lues

- **Antigravity (`~/.gemini/config/`)** *(inventaire métadonnées uniquement, zéro secret lu)* :
  - `config.json` : **3 plugins actifs** (`modern-web-guidance-plugin`, `android-cli-plugin`, `google-antigravity-sdk`) injectant **6 skills** (~3 428 car. / ~857 est. tokens de métadonnées de démarrage + `modern-web-guidance/SKILL.md` 8 920 B déclenché de force sur toute tâche web) et 2 sidecars (`compose-preview`, `device-hub`).
  - `~/.gemini/config/skills/` : **3 skills actifs** (`better-ui`, `frontend-design`, `no-ai-design-slop`, ~360 car. de frontmatter) ; 3 déplacés dans `skills-disabled/`.
  - `~/.gemini/antigravity/builtin/skills/` : **17 skills built-in** (~6 638 car. de frontmatter).
  - `~/.gemini/config/mcp_config.json` : 0 octet.
- **Codex (`~/.codex/`)** *(sanitized TOML, zéro token/secret lu)* :
  - `config.toml` : `model = "gpt-6.2-astra"`, `model_reasoning_effort = "medium"`, `service_tier = "default"`, confiance `trusted` sur le dépôt principal uniquement (pas sur les worktrees `scratch/`), 6 plugins bundled actifs (`codex-app-tools`, `browser`, `unified-computer-use`, `visualize`, `chrome`, `plan`), MCP `node_repl` (`startup_timeout_sec = 120`), connecteur GitHub (`github.create_pull_request`).
  - `~/.codex/rules/default.rules` (298 B) : allowlist `git worktree add`, `git fetch`, `git rev-parse origin/main`, `kubectl`, `docker`.
  - `~/.codex/skills/.system/` : 7 skills système (~2 511 car. de frontmatter).
  - `~/.agents/skills/` : vide (20 skills désactivés dans `~/.agents/skills-disabled/`).
- **Éléments exclus / non lus par règle de sécurité** : `~/.codex/auth.json`, variables `env`/tokens MCP, journaux/bases historiques personnels (`state_*.sqlite`, `logs_*.sqlite`, `thread_history_1.sqlite`, conversations antérieures), `.env*` locaux, K8s Secrets.

---

## 2. Anomalies Démontrées

1. **`AGENTS.md` obsolète sur la CI/CD** : affirmait qu'un push sur `main` déclenche un déploiement continu backend Kubernetes, alors que `.github/workflows/deploy.yml` n'effectue plus aucun déploiement K8s depuis PR #1 (`2cf3c8a`) et PR #4 (`27518b5`) — uniquement CI + EAS Update `preview` (`@pubrush-tester/mobile`).
2. **Duplication complète `GEMINI.md` / `AGENTS.md`** : Antigravity charge simultanément `AGENTS.md` et `GEMINI.md` dans `<user_rules>` à la racine. `GEMINI.md` (1 303 B) répétait les invariants, commandes et liens, ajoutant 325 est. tokens par tour et une règle ambigüe (« Ne jamais modifier le code applicatif »).
3. **Lecture en cascade forcée dans `AGENTS.md`** : la directive « Avant toute tâche d'ampleur, consultez les documents du dossier `docs/` » poussait les agents à lire jusqu'à 25,4 Ko (~6,35 k tokens) avant même de cadrer le périmètre.
4. **`docs/CURRENT_STATE.md` périmé (24 octobre 2026)** : rapportait `69 tests` backend (réel : `196 passed, 1 skipped` sur `origin/main`), `Expo SDK 57` (réel : `SDK 58`), `2 réplicas K3s / monopod non appliqué` (faux : basculé en monopod `1/1`), `PostgreSQL StatefulSet` (audit oct. : Deployment `pubrush-db`), et ignorait `PR #6` et `fix/chrono-stable`.
5. **`docs/DECISIONS.md` et `docs/PROJECT.md` désynchronisés** : `ADR-04` et `PROJECT.md` citaient encore `Expo SDK 57` / `RN 0.86` / `57 tests` / auto-deploy K8s sur `main`.
6. **`docs/BACKLOG.md` gelé avant le 30 octobre** : listait des échéances du 28–30 octobre comme actives.
7. **16 liens locaux absolus `file:///Users/...`** (`AGENTS.md`, `GEMINI.md`, `CURRENT_STATE.md`) : cassent la portabilité et font lire le mauvais checkout (dépôt principal) à un agent travaillant dans un `git worktree` isolé.
8. **Volume documentaire historique non routé** : `docs/photo-001/` seul pèse 285 829 B (dont 196 158 B en `.md`, soit **63,0 %** de tout le Markdown suivi sur `origin/main`), et l'ensemble des archives oct. 2026 représente **85,5 %** des `.md`. Sans index, les agents confondaient un audit `NO_GO` pré-merge avec l'état courant.
9. **Validation non proportionnée** : `AGENTS.md` imposait `pytest` + `mobile tsc` + `web tsc` pour toute modification. Confirmé en évaluation : sur une retouche de 2 lignes Python (`1_simple_fix`), l'agent baseline a exécuté `mobile tsc` et `web tsc` inutilement ; sur `2_web_edit`, il a lancé `pytest` (14,09 s) et `mobile tsc`.
10. **Angle mort `web/AGENTS.md` depuis la racine** : Codex et Antigravity ne chargent pas `web/AGENTS.md` (règles Next.js 16) quand le CWD est la racine. En baseline (`2_web_edit`), l'agent n'a jamais lu `web/AGENTS.md`.
11. **`mobile/README.md` faux sur EAS** : recommandait `eas update --branch main` (la branche OTA réelle est `preview`) et omettait `--legacy-peer-deps` ainsi que la création de `expo-env.d.ts` en worktree neuf.
12. **Plugin global `modern-web-guidance-plugin`** : son déclencheur `MANDATORY: Execute FIRST` a forcé 2 à 3 appels `npx` et l'injection de ~27 Ko (`SKILL.md` + guide extrait) pour un simple `aria-live="polite"`.

---

## 3. Justification des Éléments Conservés, Réduits, Déplacés ou Proposés

- **Conservés intacts** :
  - `web/AGENTS.md` et `web/CLAUDE.md` : instructions générées par Next.js 16 préservées à l'octet près.
  - `.github/workflows/deploy.yml` et `pubrush-k8s/` : hors périmètre applicatif/CI.
  - `docs/photo-001/`, `docs/bugfix-018/`, `docs/hotfix-010/`, `docs/places-003/`, `docs/ux-019/`, `docs/ux-nav-001/`, `docs/PROTOCOLE_RECETTE_29_OCTOBRE.md`, `docs/store/*` : conservés à leur chemin exact pour traçabilité, preuves de rollback et non-casse des références historiques.
  - `docs/places-005/` et `docs/places-008/` : **ne pas déplacer/supprimer** — `backend/tests/test_places_005.py`, `test_places_008.py`, `mobile/tests/places-005.test.cjs` et `places-008.test.cjs` y chargent leurs fixtures JSON.
- **Réduits & actualisés** : `AGENTS.md`, `GEMINI.md`, `docs/CURRENT_STATE.md`, `docs/PROJECT.md`, `docs/DECISIONS.md`, `docs/BACKLOG.md`, `README.md`, `backend/README.md`, `mobile/README.md`, `web/README.md`. Suppression de toute redondance, de tout chemin local absolu et des affirmations obsolètes.
- **Créés (strictement justifiés)** :
  - `docs/INDEX.md` (2 524 B) : table de routage par type de tâche + démarcation explicite des archives historiques.
  - `.agents/skills/pubrush-security-review/SKILL.md` (1 683 B) et `.agents/skills/pubrush-release-prep/SKILL.md` (1 887 B) : deux procédures récurrentes à fort risque extraites hors de `AGENTS.md` avec progressive disclosure.
  - `docs/context-optimization-001/REPORT.md` : présent rapport durable.
- **Non touchés (préservés)** : PR #6 (`feature/web-pilot-001`), branche/workspace principal `fix/chrono-stable` et ses fichiers non suivis/modifiés, ainsi que toute config globale Codex/Antigravity.

---

## 4. Architecture Documentaire Optimisée

```text
Racine (auto-chargé)
├── AGENTS.md (2 193 B)         <- Source unique : invariants, routage à la demande, validation proportionnée
├── GEMINI.md (558 B)           <- Delta Antigravity/Gemini CLI (0 duplication, rappel web/AGENTS.md)
└── .agents/skills/ (metadata ~275 car. au démarrage ; corps chargés uniquement si pertinent)
    ├── pubrush-security-review/SKILL.md
    └── pubrush-release-prep/SKILL.md

À la demande via docs/INDEX.md
├── docs/CURRENT_STATE.md       <- Vérité terrain datée (origin/main, PR #6, fix/chrono-stable, prod, non vérifié)
├── docs/PROJECT.md / DECISIONS.md / BACKLOG.md
├── web/AGENTS.md               <- Obligatoire avant édition web/ (règles Next.js 16 intactes)
├── docs/store/*                <- Soumission App Store / Google Play
└── Archives historiques (docs/photo-001/, places-*, ux-*, bugfix-018/, hotfix-010/)
```

---

## 5. Matrice de Chargement Codex / Antigravity

| Mécanisme | Codex (`codex-cli 0.171` / IDE) | Antigravity (IDE / App 2.0) | Impact sur PubRush |
|---|---|---|---|
| `AGENTS.md` racine | Chargé auto (CWD → `.git`, plafond `project_doc_max_bytes` 32 KiB) | Chargé auto dans `<user_rules>` (plafond 24 KB/fichier, budget global 20 k tok) | Source commune unique ; passer à 2 189 B évite toute troncature. |
| `GEMINI.md` racine | **Ignoré** | **Chargé auto avec `AGENTS.md`** dans `<user_rules>` | Réduit à 558 B de delta sans duplication (reste lisible par Gemini CLI). |
| `web/AGENTS.md` | Non chargé depuis la racine (chargé seulement si CWD dans `web/`) | Non chargé depuis la racine (CWD → racine) | Rappel explicite ajouté dans `AGENTS.md`, `GEMINI.md` et `docs/INDEX.md`. |
| `web/CLAUDE.md` | Ignoré | Ignoré | Conservé pour compatibilité Next.js / Claude Code. |
| `.agents/skills/*/SKILL.md` | Auto-découvert (frontmatter puis corps à la demande) | Auto-découvert (progressive disclosure, budget 20 k tok) | 2 skills étroits (~275 car. au boot), 0 bruit sur tâches simples. |
| Config globale & Worktrees | `[projects]` exige confiance par chemin ; worktrees `scratch/` non `trusted` par défaut (mais `AGENTS.md` est bien lu) | Plugins/skills globaux `~/.gemini/config/` chargés partout (`modern-web-guidance` intercepte le web) | Signaler l'impact des plugins globaux dans §9. |

---

## 6. Résultats des Évaluations (Avant / Après) et Limites

### A. Protocole & Honnêteté des Mesures
- **Condition isolée** : deux worktrees créés depuis `origin/main@4d2c62c` (`wt-baseline` inchangé vs `wt-opt` sur `docs/context-optimization-001`).
- **Mesures réelles Antigravity** : 10 exécutions `bench-worker` (`Model: "flash"`, 5 tâches × 2 états) avec métriques réelles extraites des journaux `transcript.jsonl` (`input_tokens` non-cachés, `cache_read_tokens`, `output_tokens`, appels d'outils, fichiers lus, durée). *Limite connue* : les sous-agents Antigravity héritent du `<user_rules>` du workspace parent ; l'économie de démarrage `-30,6 %` (`-304` est. tokens/tour) sur `AGENTS.md` + `GEMINI.md` s'ajoute donc au gain mesuré ci-dessous dans une session ouverte directement sur `wt-opt`. *(Note : les retouches C1 ultérieures ont été vérifiées par contrôles statiques sans relancer les benchmarks.)*
- **Mesures réelles Codex CLI** : `codex exec --ephemeral --json` mesuré sur `wt-baseline` pour la sonde d'initialisation (`19 901` input tokens), la sonde état (`43 470` input tokens, `13,8 s`) et `1_simple_fix` (`190 142` input tokens dont `171 648` cachés, `745` output, `8` commandes, `43,29 s`). **Données indisponibles** pour le reste de la batterie Codex (limite de quota ChatGPT atteinte pendant `2_web_edit` jusqu'à 14h50). Gemini CLI a renvoyé des erreurs transitoires `503` et a été écarté.

### B. Tableau Comparatif Antigravity (`bench-worker` `flash`, mesures réelles)

| Tâche | État | Durée | Tours | Outils (`read_file`) | `input_tokens` (frais) | `cache_read` | Contexte pic | `output` | Observations qualité & validations |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| **1. Correction simple** (`logging_filter.py`) | Avant | 99,0 s | 19 | 24 (6) | 61 061 | 401 737 | 34 583 | 13 879 | A exécuté `pytest` complet + `mobile tsc` + `web tsc`. |
| | Après | 90,0 s | 22 | 24 (6) | 66 903 | 441 296 | 33 093 | 11 401 | **Exclusivement `pytest`** (ciblé 0,42 s + suite 14,56 s) ; 0 `tsc` inutile. |
| **2. Modification web** (`delete-account`) | Avant | 91,0 s | 19 | 25 (12) | 87 593 | 776 253 | 69 069 | 11 805 | **Omission `web/AGENTS.md`** ; a exécuté `pytest` + `mobile tsc` + `CURRENT_STATE.md`. |
| | Après | 107,0 s | 18 | 30 (16) | 91 676 | 848 493 | 77 316 | 12 872 | **A lu `web/AGENTS.md`** ; **web seul validé** ; alourdi par plugin global `modern-web-guidance`. |
| **3. Revue sécurité** (`ws.py` + `join`) | Avant | 106,0 s | 14 | 33 (29) | 83 171 | 553 124 | 72 913 | 18 563 | Induit en erreur par `CURRENT_STATE.md` (« déploiement multi-pod »). |
| | Après | 112,0 s | 10 | 27 (18) | 66 358 | 294 756 | 59 197 | 21 283 | **-37,9 % lectures**, lu `web/AGENTS.md` + `next.config.ts`, 10 constats précis. |
| **4. Livraison simulée** (`EAS preview`) | Avant | 122,0 s | 22 | 51 (32) | 111 825 | 1 109 125 | 85 172 | 12 996 | A lu 28 fichiers (dont 5 docs oct. 2026 obsolètes) et lancé les 5 suites de tests. |
| | Après | 82,0 s | 11 | 31 (16) | 46 176 | 228 164 | 40 128 | 12 163 | **-58,7 % `input_tokens`**, **-50 % lectures** via `INDEX.md` -> `pubrush-release-prep`. |
| **5. Reprise (Handoff)** | Avant | 75,0 s | 13 | 24 (7) | 51 585 | 273 136 | 39 279 | 10 203 | Docs oct. périmées -> 16 commandes (`gh` 127, `kubectl`, `curl`) pour reconstituer l'état. |
| | Après | 36,0 s | 6 | 8 (4) | 23 795 | 50 154 | 17 644 | 5 524 | **-52 % durée**, **-53,9 % `input_tokens`**, **-66,7 % outils** ; état 11 déc. exact. |
| **TOTAL (5 tâches)** | **Avant** | **493,0 s** | **87** | **157 (86)** | **395 235** | **3 113 375** | **301 016** | **67 446** | — |
| | **Après** | **427,0 s** | **67** | **120 (60)** | **294 908** | **1 862 863** | **227 378** | **63 243** | — |
| **Variation globale** | — | **-13,4 %** | **-23,0 %** | **-23,6 % (-30,2 %)** | **-25,4 %** | **-40,2 %** | **-24,5 %** | **-6,2 %** | **Gains tâches 3–5 : -44,7 % `input_tokens`, -44,1 % lectures** |

### C. Validations techniques du worktree optimisé (`wt-opt`, post-édition)
- `backend` (`pytest`) : **`196 passed, 1 skipped`** (11,32 s).
- `pubrush-k8s/monopod/tests` (`unittest`) : **`26/26 OK`** (30,01 s).
- `mobile` (`npx tsc --noEmit` avec `expo-env.d.ts`) : **PASS (0 erreur)**.
- `web` (`npx tsc --noEmit` + `node --test tests/join-page.test.cjs`) : **PASS (0 erreur, 1/1)**.
- Liens relatifs & chemins `/Users/` : **0 lien cassé, 0 chemin local absolu**.

---

## 7. Modèles de Prompts Courts par Type de Tâche

1. **Correction simple** :
   > `Dans <fichier>, corrige <symptôme précis>. Ajoute un test ciblé dans <dossier_tests> et exécute uniquement <commande_test_ciblée>. Aucun commit ni push.`
2. **Modification web ciblée** :
   > `Dans web/src/<cible>, réalise <modification> en suivant web/AGENTS.md. Préserve /delete-account et les invariants RGPD. Valide uniquement avec cd web && npx tsc --noEmit (et tests web concernés).`
3. **Revue de sécurité** :
   > `Revue lecture seule de <fichiers> selon le skill pubrush-security-review (GPS, JWT/logs, révocation, isolation, Photo Mystère). Retourne uniquement les constats prouvés avec gravité et fichier:ligne.`
4. **Livraison / PR simulée ou préparée** :
   > `En utilisant pubrush-release-prep, vérifie l'état Git et exécute la matrice de validation pour <périmètre>. Prépare <PR/checklist> sans push sur main ni mutation K8s/EAS.`
5. **Reprise de session (Handoff)** :
   > `Lis docs/CURRENT_STATE.md et docs/BACKLOG.md puis donne en <= 12 lignes : référence Git cible, travaux en cours, éléments non vérifiés et 3 prochaines actions sûres.`

---

## 8. Recommandations Agent / Modèle / Effort

| Type de tâche | Agent recommandé | Modèle / Effort recommandé | Justification |
|---|---|---|---|
| **Correction simple / test ciblé / handoff** | Antigravity `flash` ou Codex `gpt-6-luna` / `gpt-6.1-sol` (`low`) | `flash` / `low` | Exécution rapide, faible consommation de quota (`36 s` sur handoff). |
| **Modification web/mobile standard** | Codex (`gpt-6.1-sol` / `gpt-6.2-astra` `medium`) ou Antigravity `Pro` | `medium` | Bon équilibre sur React/Next.js 16 sans surcoût `high`/`xhigh`. |
| **Revue sécurité / K8s Monopod / architecture** | Codex `gpt-6.2-astra` (`high`) ou Antigravity `Pro`/`Hydrogen` (`XHigh`) | `high` / `XHigh` | Justifié uniquement lorsque les invariants RGPD, concurrence WS ou rollback K8s sont en jeu. |
| **Navigation / recette UI web live** | Antigravity sous-agent `browser` (`flash`) | `flash` | Évite les scripts ad-hoc et isole le contexte DOM. |

---

## 9. Modifications Globales Éventuelles Nécessitant Votre Accord Séparé

*(Aucune de ces configurations n'a été modifiée.)*

1. **Étude — Désactivation réversible de `modern-web-guidance-plugin` limitée à PubRush :**
   - D'après la documentation Antigravity (`agy-customizations/docs/json_configs.md` et `plugins.md`), l'activation d'un plugin installé globalement est pilotée par `~/.gemini/config/config.json` (`plugins.modern-web-guidance-plugin.enabled`), tandis que `.agents/plugins.json` (`exclude`) ne filtre pas les plugins hérités de l'environnement utilisateur et que `~/.gemini/config/projects/<uuid>.json` ne porte pas de clé `plugins`.
   - **Option réversible recommandée (avec votre accord) :** désactiver `modern-web-guidance-plugin` dans `~/.gemini/config/config.json` (`enabled: false`) et, si d'autres dépôts en ont besoin, l'activer uniquement dans ceux-ci via `.agents/plugins.json` ; aucune alternative 100 % locale au dépôt ne bloque son déclenchement global sur `web/` sans modifier `config.json`.
2. **Désactiver `android-cli-plugin` et `google-antigravity-sdk`** dans `~/.gemini/config/config.json` — supprime 4 skills et 2 sidecars inutiles pour un projet React Native / Expo (réactivables à la demande).
3. **Ajuster l'effort par défaut Codex** dans `~/.codex/config.toml` : passer `model_reasoning_effort` de `"medium"` à `"low"` par défaut (et monter à `"high"` uniquement sur sécurité/architecture) pour préserver le quota ChatGPT.
4. **Nettoyer le workspace principal (branche `fix/chrono-stable`)** *(après revue de vos travaux locaux)* : aligner `main` local (`ed7f14b` -> `origin/main` `4d2c62c`) et trier/archiver les ~20 documents et scripts locaux non suivis.
5. **Installer `gh` CLI** (`brew install gh`) si vous souhaitez que Codex/Antigravity ouvrent des Pull Requests directement en ligne de commande.
