# Instructions Agents — PubRush

Source commune Codex / Antigravity. Utiliser uniquement des chemins relatifs au dépôt (jamais de liens locaux `file:///...`).

## Invariants
- **Git & Livraison** : Zéro commit sur `main`, merge, push sur `main` ou mutation prod (K8s, EAS, BDD) sans validation explicite. Branche dédiée (`feat/`, `fix/`, `docs/`, Conventional Commits). Sur `main`, `.github/workflows/deploy.yml` exécute uniquement CI + EAS Update `preview` (`@pubrush-tester/mobile`, sans Metro ni Mac ; **zéro deploy K8s auto**). Préserver les autres PR actives et le travail local non commité.
- **GPS & RGPD** : Jamais de persistance GPS en BDD ou `localStorage` ; diffusion RAM via WebSockets pendant un barathon actif uniquement (TTL 60 s).
- **Stores & Photo Mystère** : Préserver `DELETE /me` + `/delete-account` autonome. Conserver Photo Mystère derrière `PHOTO_MYSTERY_ENABLED` / `PHOTO_MYSTERY_ALLOWLIST`, `is_guest=false` et `/tmp` RAM chiffré.
- **Sécurité & Isolation** : Docker non-root (`pubrush` UID 10000, `nextjs` UID 1001), zéro secret commité, isolation prod/recette et K8s monopod `1/1` (`Recreate`).
- **`web/` (Next.js 16)** : Lire `web/AGENTS.md` avant toute édition dans `web/`.

## Routage à la demande (ne pas tout lire par défaut)
- État vérifié (`origin/main`, branches/PR actives, prod, non vérifié) : `docs/CURRENT_STATE.md`
- Carte documentaire & archives historiques : `docs/INDEX.md`
- Architecture / ADR / Backlog : `docs/PROJECT.md`, `docs/DECISIONS.md`, `docs/BACKLOG.md`

## Validation proportionnée
- Doc seule : vérifier liens relatifs et cohérence factuelle.
- Pour tout test Docker local, utiliser `docker run --rm` quand le cycle de vie le permet. Nommer ou étiqueter les ressources temporaires par exécution. Après collecte du résultat et des journaux, nettoyer même en cas d’échec les conteneurs, réseaux, volumes de test et images construites exclusivement pour cette exécution. Pour Compose, utiliser un projet dédié et réserver `down --volumes` aux volumes jetables de ce projet. Vérifier la disparition des ressources et signaler tout reste. Préserver les images de base partagées, les bases persistantes, les ressources préexistantes et les images de livraison. Proscrire les purges Docker globales dans les tâches de test.
- `backend/` : `cd backend && PYTHONPATH=. .venv/bin/pytest` *(cibler d'abord, suite complète pré-PR)*.
- `mobile/` : `cd mobile && npx tsc --noEmit` *(en worktree neuf, créer `expo-env.d.ts` si absent)* + `node --test mobile/tests/<cible>.test.cjs`.
- `web/` : `cd web && npx tsc --noEmit` + `node --test web/tests/join-page.test.cjs` *(+ `npm run build` si routes/SSR/headers modifiés)*.
- `pubrush-k8s/` : `python3 -m unittest discover -s pubrush-k8s/monopod/tests -v`.
- Multi-composants / pré-PR : `pytest` + `mobile tsc` + `web tsc` + tests ciblés.
