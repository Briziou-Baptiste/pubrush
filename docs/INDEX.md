# Index Documentaire — PubRush

Routage rapide pour éviter les lectures inutiles. Lire uniquement la section correspondant à la tâche.

## 1. Routage par Type de Tâche

| Type de tâche | Documents à lire en priorité | Notes |
|---|---|---|
| **Reprise / état du projet** | `docs/CURRENT_STATE.md`, `docs/BACKLOG.md` | Distingue `origin/main`, branches/PR actives, local et prod. |
| **Roadmap produit & arbitrages** | `docs/product-roadmap-001/REPORT.md`, `docs/BACKLOG.md` | Arbitrages propriétaire du 13 déc. 2026 (`IMP-01` à `IMP-22`). |
| **Correction ciblée backend / mobile** | `AGENTS.md` + fichiers code/tests concernés | Inutile de lire `docs/PROJECT.md` ou `docs/photo-001/`. |
| **Modification `web/` (Next.js 16)** | `web/AGENTS.md` (+ `web/README.md` si build/routes) | `web/AGENTS.md` non auto-chargé depuis la racine. |
| **Architecture / ADR** | `docs/PROJECT.md`, `docs/DECISIONS.md` | Contexte système, stack et choix d'architecture. |
| **Sécurité / RGPD / audit** | `.agents/skills/pubrush-security-review/SKILL.md` + `AGENTS.md` | Vérifier GPS RAM, JWT logs, `DELETE /me`, Photo Mystère, UIDs Docker. |
| **Livraison / EAS / K8s Monopod** | `.agents/skills/pubrush-release-prep/SKILL.md`, `docs/CURRENT_STATE.md`, `.github/workflows/deploy.yml`, `pubrush-k8s/monopod/` | CI = validation + EAS `preview` sur `main` ; zéro deploy K8s auto. |
| **Publication Stores (iOS / Android)** | `docs/store/RELEASE_CHECKLIST.md`, `docs/store/PRIVACY_POLICY.md`, `docs/store/TERMS_OF_SERVICE.md` | Métadonnées dans `docs/store/APP_STORE_METADATA.md` et `GOOGLE_PLAY_METADATA.md`. |
| **Photo Mystère (historique & specs)** | `docs/photo-001/` *(à la demande uniquement)* | Code déjà fusionné sur `main` (PR #2) derrière `PHOTO_MYSTERY_ENABLED`. |

## 2. Archives Historiques Conservées (lecture à la demande uniquement)

Ces dossiers retracent l'historique d'octobre 2026 et **ne reflètent pas l'état courant** :

- `docs/photo-001/` : audit pré-implémentation (`AUDIT.md` antérieur au merge PR #2), architecture, sécurité RGPD, plan de tests et `release-2026-10-30-codex/` (manifestes, templates non appliqués, test `test_rollback_cleanup.py`).
- `docs/places-005/` et `docs/places-008/` : **ne pas déplacer ni supprimer** — contiennent des fixtures JSON lues directement par les tests backend et mobile.
- `docs/bugfix-018/`, `docs/hotfix-010/`, `docs/places-003/`, `docs/ux-019/`, `docs/ux-nav-001/`, `docs/PROTOCOLE_RECETTE_29_OCTOBRE.md` : rapports et protocoles d'octobre 2026 conservés pour traçabilité.
- `docs/context-optimization-001/REPORT.md` : audit, matrice Codex/Antigravity, benchmarks et modèles de prompts courts.
