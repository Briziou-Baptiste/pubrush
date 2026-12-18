# PubRush — WEB-UX-001 Qualification

- **Base commit**: `84ba28948f6e94d631385291843429b547783c56`
- **Branch**: `feat/web-ux-001`
- **Scope**: Web UI/UX modernization (`web/` + lightweight `.agents/skills/pubrush-ui-ux/SKILL.md`). Zero mobile/backend/migration/EAS/VPS changes. `WEB-MAP-001` and lots 4–5 excluded.
- **Verdict**: `READY_FOR_VISUAL_AND_INDEPENDENT_REVIEW`

## 1. Frontend Skills Audited & Installed

Installed into `~/.agents/skills/` (shared discovery by Antigravity and Codex; `frontend-design` also present in `~/.gemini/config/skills/`):

| Skill | Upstream Repository | Commit SHA | Audit |
|---|---|---|---|
| `frontend-design` | `anthropics/skills` | `c82f95bc9d46711013adb11f692bcd915f559ce0` | Official license, clean |
| `react-best-practices` | `vercel-labs/agent-skills` | `18e8440f8e9eebe072fe1617bf19af957e942a97` | MIT, v1.0.0, clean |
| `web-design-guidelines` | `vercel-labs/agent-skills` | `18e8440f8e9eebe072fe1617bf19af957e942a97` | v1.1.0, clean |
| `shadcn` | `shadcn-ui/ui` | `b37b8de86abf8da35698ac8a0249118959330ed6` | Official, clean |
| `playwright-cli` | `microsoft/playwright-cli` | `d699ce8a1bab86b75e25caf3c465b821b1ca24a1` | Official (`@playwright/cli` `0.1.27`), clean |

Lightweight project skill added: `.agents/skills/pubrush-ui-ux/SKILL.md` (on-demand, zero duplication of upstream skills or `AGENTS.md`).

## 2. Design System & Minimal Dependencies

Adopted `shadcn/ui` conventions (`web/components.json`, `web/src/components/ui/`), preserving the dark rose-violet identity, `Brand` logo, and `Footer`:

- `@radix-ui/react-dialog`, `@radix-ui/react-dropdown-menu`, `@radix-ui/react-popover`, `@radix-ui/react-tabs`, `@radix-ui/react-slot`
- `class-variance-authority`, `clsx`, `tailwind-merge`
- `react-day-picker` v9 + `date-fns` v4 (`fr` locale)

## 3. UI/UX Modernization Summary

- **Dashboard (`/app`)**: Compact header + spotlight grid highlighting **En cours** and **Prochain** barathon side-by-side; **Historique récent** capped at 3 items with `Voir tout (N)` / `Réduire` toggle; contextual `DropdownMenu` actions.
- **Navigation (`MemberSpace`)**: Sticky compact bar with primary nav (`Accueil`, `Participants`) and harmonized user `DropdownMenu` (`Profil`, `Administration` for admins, mobile quick links).
- **Date & Time (`DateTimePicker`)**: Popover + React DayPicker v9 (`fr`) + accessible local hour/minute selectors and quick presets (`18:00`, `19:30`, `20:00`, `21:00`). Shared UTC/local helpers in `web/src/lib/dateTime.ts`.
- **Create (`/app/create`)**: Compact 3-step indicator, `DateTimePicker`, clean non-stretched controls, aligned route reorder/delete rows.
- **Planned (`/app/planned/[id]`)**: Compact 2-column desktop layout (`Parcours` + Radix `Tabs` for `Planification` / `Invitations`), Radix `Dialog` confirmation replacing `window.confirm`.
- **Active (`ActiveCommands`, `StopTimer`)**: Cohesive compact controls, Radix `Dialog` for `Clôturer` / `Arrêter`, tabular-nums countdown; all auth, WS connection, and real-time concurrency guards preserved.

## 4. Qualification Results

- `cd web && npx tsc --noEmit`: **PASS** (0 errors)
- `cd web && npm run build`: **PASS** (20/20 routes generated)
- `cd web && npx eslint <modified files>`: **0 errors** on all new/modified code (1 pre-existing `react-hooks/refs` warning in untouched `StopTimer.tsx` logic)
- `node --test tests/invite-admission.test.cjs tests/stability-001.test.cjs`: **4/4 PASS** (note: `join-page.test.cjs` and `recette-proxy.test.cjs` require `mobile/node_modules/typescript`, verified in CI)
- **Local/UTC roundtrip**: `2026-12-31T21:30` (CET) ↔ `2026-12-31T20:30:00.000Z` (UTC) **PASS**
- **Responsive overflow check (`320`, `375`, `390`, `1280` px)** across `/app`, `/app/create`, `/app/planned/42`, `/app/active/101`, `/login`: **0 overflows** (before & after)
- **Before/after screenshots**: captured via Playwright headless Chromium in session scratch (`screenshots/before/` and `screenshots/after/`).

## 5. Quota & Duration Telemetry

- Execution duration: ~5 minutes wall-clock
- Exact token / Helium quota counters: not exposed inside the agent runtime environment (zero extra AI calls performed).

## 6. Correctif final C2

- **Contraste jour sélectionné au survol** (`web/src/components/ui/calendar.tsx`) : dégradé ajusté à `from-rose-700 to-violet-700` (**6,29:1** à **7,10:1** vs `#ffffff`) et au survol `hover:from-rose-800 hover:to-violet-800` (**8,02:1** à **8,98:1** vs `#ffffff`), les autres états restant inchangés. Capture : `docs/web-ux-001/calendar-selected-hover-desktop.png`.
- **Tests DST obligatoires en CI** (`.github/workflows/deploy.yml`) : exécution systématique de `(cd web && TZ=Europe/Paris node --test tests/datetime-dst.test.cjs)` dans le job `Web TypeScript Check`.
