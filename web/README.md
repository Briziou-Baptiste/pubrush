# PubRush Web (Next.js 16 Standalone)

Next.js `16.4.2` (`output: "standalone"`), React 19, Tailwind CSS v4, Leaflet.

Before modifying any code in `web/`, read [`web/AGENTS.md`](AGENTS.md) for Next.js 16 breaking changes and `node_modules/next/dist/docs/`.

## Routes
- Public & Compliance: `/`, `/cgu`, `/privacy`, `/legal`, `/delete-account` (`DELETE /me`).
- Live Features: `/login`, `/profile`, `/join/[code]`, `/photo-capture`, `/admin`.

## Development & Validation
```bash
cd web
npm ci
npm run dev
npx tsc --noEmit
node --test tests/join-page.test.cjs
```
Production container runs via `web/Dockerfile` (`node:22.23.4-alpine`, non-root `nextjs` UID 1001).
