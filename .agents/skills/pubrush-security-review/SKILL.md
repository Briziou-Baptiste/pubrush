---
name: pubrush-security-review
description: Audit PubRush code changes against GPS privacy, JWT log redaction, account deletion, Photo Mystère, and container invariants.
---

# PubRush Security Review Checklist

Read only the code files in scope, verify each relevant invariant, and cite `file:line` + severity for proven findings only.

## 1. GPS & Session Privacy
- Confirm user GPS coordinates are never persisted in SQL models, Alembic migrations, `localStorage`, or disk logs.
- Verify live GPS broadcast happens only in RAM over WebSockets for `started` barathons, obeys TTL expiry (60 s), and clears on `/stop`, `/finish`, participant removal, or `1008`/`1000` WS close.

## 2. JWT, Logs & Auth
- Verify `SensitiveDataFilter` redacts `Bearer`, `token=`, `token%3D`, `access_token=`, and `code=` in both standard and 5-tuple `uvicorn.access` records without leaking tokens in query strings or headers.
- Check `Referrer-Policy: no-referrer` and `Cache-Control: no-store` on sensitive routes (`/join`, `/photo-capture`).
- Verify guest sessions (`is_guest`) cannot escalate to member-only privileges or hijack existing accounts.

## 3. Store Compliance & Photo Mystère
- Confirm `DELETE /me` and `/delete-account` remain functional without the mobile app, purge reset tokens, and close active WebSockets (`1008`).
- Confirm Photo Mystère stays gated by `PHOTO_MYSTERY_ENABLED` / `PHOTO_MYSTERY_ALLOWLIST`, enforces `is_guest=false` in SQL, and stores media encrypted in `/tmp` RAM only.

## 4. Containers & Isolation
- Confirm non-root users (`pubrush` UID 10000, `nextjs` UID 1001), `readOnlyRootFilesystem`, no committed secrets, and separation of staging/prod targets.
