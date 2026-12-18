# WEB-FULL-EXPERIENCE-001 — Lot 2

Base : main post-fusion PR #17, `2650bb0addc1e5ac4dfdd8a7dcb6c5eab77c0f98`.

## Périmètre

- Assistant de création : configuration, parcours et récapitulatif, carte et recherche existantes, ajout/retrait/réorganisation avant création.
- Fiche planifiée du créateur : date, ajout et remplacement d’étape, partage du code et accès à la gestion existante des admissions/participants.
- API existantes et données partagées avec le mobile. Le paramètre facultatif `planned_only` protège les modifications d’étape contre un démarrage concurrent. Le déplacement de la date préserve la durée prévue.
- Le manifeste privé inclut désormais `/api/barathons`, et les chemins `/app/*` et numériques d’API bénéficient du confinement existant. Aucun changement de production.
- Aucun changement des sources mobiles ni migration.

## Qualification locale

| Vérification | Résultat |
|---|---|
| Backend complet SQLite | 327 PASS, 10 skipped (dont qualifications PostgreSQL) |
| Tests des trois modes, sessions invité/membre, CSRF, lecture mobile, isolation et modifications planifiées | PASS dans la suite backend |
| TypeScript web | PASS |
| Build Next.js | PASS |
| Tests Node web | 32 PASS |
| TypeScript mobile avec la préparation Expo identique à la CI | PASS |
| Chromium sur ordinateur et viewport smartphone | BLOCKED |
| Captures principales | En attente de qualification Chromium |

La recherche de bars du scénario navigateur est déterministe, au moyen de réponses interceptées sur la route existante. Les mutations passent par le backend local jetable. Chrome et Chromium headless échouent au lancement sur Mac, avec `bootstrap_check_in` refusé dans `mach_port_rendezvous_mac.cc`. Docker est inaccessible dans cette session. Aucune capture réelle n’a donc pu être produite.

## Reproduire le scénario navigateur

Dans un environnement local autorisant Chromium, après installation des dépendances web et backend, avec Playwright disponible :

```bash
cd web && npm run build
cd ..
mkdir -p /tmp/pubrush-planning-shots
PUBRUSH_PLANNING_ONLY=1 \
PUBRUSH_SHOTS=/tmp/pubrush-planning-shots \
PUBRUSH_TEST_PYTHON="$PWD/backend/.venv/bin/python" \
PUBRUSH_PLAYWRIGHT_MODULE=/chemin/vers/playwright \
node web/tests/qualify-admissions.cjs
```

Le scénario réutilise le prévol positif d’identité de la base jetable, les ports loopback et le proxy HTTPS local du lot précédent. Il vérifie création, ordre, rejet API, modification de date, ajout/remplacement d'étape, isolation et CSRF. Les captures prévues utilisent les largeurs 1280 et 390 px.

Verdict : **BLOCKED** tant que la recette Chromium et les captures ne sont pas acquises.
