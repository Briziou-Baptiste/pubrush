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

## Installation PWA

Depuis la vitrine, « Installer PubRush » ouvre l’invite d’installation du navigateur lorsqu’elle est disponible. Sur iOS, utiliser Safari, Partager, puis Sur l’écran d’accueil et Ajouter. Sur Android, utiliser Chrome ou le menu d’installation du navigateur. Les fenêtres installées s’ouvrent en mode standalone.

La PWA nécessite une connexion pour accéder aux barathons, aux invitations et aux dépenses. Le service worker ne stocke aucune réponse et ne met aucune requête API en cache. En cas de perte de connexion, les navigations affichent une page de reprise sans données privées. Les opérations existantes restent soumises aux contrôles serveur. Une mise à jour en attente s’active après fermeture de toutes les fenêtres contrôlées par l’ancien service worker, sans rechargement forcé pendant une soirée.

Le GPS web nécessite une autorisation du navigateur et un contexte sécurisé. iOS et Android peuvent suspendre la géolocalisation et le WebSocket lorsque l’écran est verrouillé ou que la PWA passe en arrière-plan. Le suivi GPS continu en arrière-plan et la reprise immédiate ne sont donc pas garantis comme dans une application native. Garder PubRush au premier plan pendant le suivi.
