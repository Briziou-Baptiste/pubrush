---
name: pubrush-ui-ux
description: PubRush web UI/UX conventions for dark rose-violet design system, shadcn/ui + Radix + DayPicker v9 primitives, and visual QA checkpoints.
---

# PubRush UI/UX Conventions

Load only when modifying `web/` UI. Do not duplicate rules from `frontend-design`, `vercel-react-best-practices`, `web-design-guidelines`, `shadcn`, or `playwright-cli`.

## Identity & Tokens
- Dark surface palette (`#0a0a0a` / `slate-950`, cards `slate-900/90`, borders `slate-800`).
- Primary accent: rose → violet gradient (`from-rose-600 to-violet-700`, focus ring `rose-400`); guest/invite accent: amber (`amber-400` / `amber-500`).
- Preserve existing `Brand` logo and `Footer` components.

## UI Architecture
- Primitives: `shadcn/ui` style in `web/src/components/ui/` backed by `@radix-ui/*` (Dialog, DropdownMenu, Popover, Tabs, Switch/Checkbox/Label as needed) and `react-day-picker` v9 (`fr` locale).
- Dates: edit and display in user local time; send/parse UTC ISO strings only at API boundaries (`toISOString()`).
- Density: compact dashboard highlighting **active** and **next upcoming** barathon first; history capped at **3** latest events with a toggle to view all.
- Never alter auth cookies, session sync, WebSocket real-time guarantees, or invitation/authorization flows for styling.

## Targeted Validation
- `cd web && npx tsc --noEmit && npm run lint && npm run build`
- `cd web && node --test tests/*.test.cjs`
- Visual/a11y check with `playwright-cli` or Playwright at `320`, `375`, `390`, `1280` px (zero horizontal overflow, keyboard focus visible, contrast checked).
