---
name: pubrush-release-prep
description: Distinguish read-only delivery review, PR preparation, and authorized EAS/K8s release checks without unnecessary full-suite runs.
---

# PubRush Release & Delivery Procedure

Never run `git push main`, `eas update`, `eas build`, or mutating `kubectl` commands without explicit owner approval.

## 1. Revue ciblée / Simulation lecture seule
- Inspect `git status --short --branch` and `git diff --stat origin/main` (preserve other active PR branches and local uncommitted work; zero secrets or local `file:///...` paths).
- Run only checks directly tied to the review scope; do **not** run all 4 test suites when reviewing docs or simulating commands read-only.

## 2. Préparation de PR (validation proportionnée)
- **Docs / skills only** : verify relative Markdown links, factual consistency, and `gitleaks` on changed files.
- **Code / CI / K8s changes** : run impacted suites first (`pytest` for `backend/`, `npx tsc --noEmit` + `expo-env.d.ts` check for `mobile/`, `npx tsc --noEmit` + `node --test tests/join-page.test.cjs` for `web/`, `unittest` for `pubrush-k8s/`), and run the full cross-component matrix before opening a multi-component or release PR.

## 3. Livraison effective (accord explicite requis)
- **EAS Preview (`@pubrush-tester/mobile`)** : merge approved PR into `main`; `.github/workflows/deploy.yml` runs checks and publishes `eas update --branch preview --environment preview` (iOS & Android). Never target `--branch main`.
- **EAS Rollback** : `cd mobile && eas update:republish --group <group-id> --destination-branch preview --non-interactive`.
- **K8s Production** : decoupled from `main` CI. Keep backend in Monopod `1/1` (`Recreate`) via `pubrush-k8s/monopod/` (`rollback-backend.sh`); never apply raw `backend-deployment.yaml` / `hpa.yaml` or `restore-multipod.sh` without Redis Pub/Sub and explicit sign-off.
