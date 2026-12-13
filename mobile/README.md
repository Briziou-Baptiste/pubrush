# PubRush Mobile App (Expo SDK 58)

React Native (`0.88`) & Expo SDK 58 application (`expo-router`, owner `@pubrush-tester`).

## Setup & Local Dev
```bash
cd mobile
npm ci --legacy-peer-deps
cp .env.example .env
npx expo start
```

## Validation
```bash
cd mobile
test -f expo-env.d.ts || printf '/// <reference types="expo/types" />\n' > expo-env.d.ts
npx tsc --noEmit
node --test tests/<file>.test.cjs
```

## EAS Preview & Builds
- Preview OTA updates are published automatically on push to `main` via `.github/workflows/deploy.yml` (`eas update --branch preview --environment preview`, never `--branch main`).
- Production native builds: `eas build --profile production` (requires explicit owner authorization; see `docs/store/RELEASE_CHECKLIST.md`).
