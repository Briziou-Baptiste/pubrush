---
name: pubrush-release-prep
description: Prepare or verify a PubRush PR, EAS preview delivery, or K8s monopod rollback check without unauthorized production mutations.
---

# PubRush Release & Delivery Preparation

Use this procedure when preparing a PR, verifying CI/EAS `preview` readiness, or simulating K8s Monopod/rollback steps. Never execute `git push main`, `eas update`, `eas build`, or mutating `kubectl` commands without explicit user approval.

## 1. Verify Branch & Scope
- Check `git status --short --branch` and `git diff --stat origin/main`.
- Confirm PR #6 (`feature/web-pilot-001`) and local uncommitted files are untouched, and zero secrets or local `file:///...` paths appear in the diff.

## 2. Required Verification Matrix
- Backend: `cd backend && PYTHONPATH=. .venv/bin/pytest`
- K8s Monopod scripts: `python3 -m unittest discover -s pubrush-k8s/monopod/tests -v`
- Mobile: `cd mobile && (test -f expo-env.d.ts || printf '/// <reference types="expo/types" />\n' > expo-env.d.ts) && npx tsc --noEmit` (+ impacted `node --test mobile/tests/*.test.cjs`)
- Web: `cd web && npx tsc --noEmit && node --test tests/join-page.test.cjs`

## 3. Delivery & Rollback Rules
- **EAS Preview (`@pubrush-tester/mobile`)**: Merge approved PR into `main`; `.github/workflows/deploy.yml` runs all checks and publishes `eas update --branch preview --environment preview` (iOS & Android, no Metro/Mac). Never publish directly to `--branch main`.
- **EAS Rollback**: `cd mobile && eas update:republish --group <group-id> --destination-branch preview --non-interactive`.
- **K8s Production**: Decoupled from `main` CI. Keep backend in Monopod `1/1` (`Recreate`) via `pubrush-k8s/monopod/switch-to-monopod.sh` / `rollback-backend.sh` until Redis Pub/Sub is deployed; never call `restore-multipod.sh` without explicit sign-off.
