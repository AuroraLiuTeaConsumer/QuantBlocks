---
name: project-ui-conventions
description: UI design system conventions — token values, component locations, mock data pattern, workspace shell layout after July 2026 redesign
metadata:
  type: project
---

## Design tokens (post July 2026 rebrand)
- `--accent` is now `#7c3aed` (violet), NOT `#2962ff` (blue)
- `--accent-bg`: `#f3eeff`, `--accent-border`: `rgba(124,58,237,0.25)`
- `--purple` / `--purple-bg` remain `#7c3aed` / `#f3eeff` (same as accent now)
- `boxShadow["card-hover"]`: `0 3px 12px rgba(124,58,237,0.09)`
- All accent-tinted box-shadows use `rgba(124,58,237,…)` — search for `rgba(41,98,255` when adding new UI to catch regressions

## Component locations (created July 2026)
- Global nav: `src/components/nav/GlobalNav.tsx` — props: `{ active: "home"|"strategies"|"markets" }`
- Portfolio components: `src/components/portfolio/` — format.ts, Sparkline.tsx, CoinBadge.tsx, AreaChart.tsx, StratTable.tsx, MarketsGlance.tsx
- Markets dropdown: `src/components/markets/Dropdown.tsx`
- Mock data: `src/lib/mock/markets.ts`, `src/lib/mock/portfolio.ts`
- Strategy workspace additions: StrategyLogicPanel.tsx, GraphEditorOverlay.tsx

## Mock data pattern
- `src/lib/mock/markets.ts` exports `series(seed, n, drift)` — deterministic LCG sparkline generator (no external entropy); still in use by MarketsPage and MarketsGlance
- `src/lib/mock/portfolio.ts` was deleted (July 2026) — replaced by `EnrichedStrategy` from real API
- Portfolio and Strategies pages now fetch from `/api/strategies` (returns `EnrichedStrategy[]`) and `/api/portfolio/equity`

## Portfolio data layer (added July 2026)
- `src/lib/portfolio/types.ts` — `EnrichedStrategy` is the canonical UI type for all portfolio components
- `src/lib/portfolio/enrich.ts` — pure enrichment function: takes raw Prisma rows, classifies strategies as launched/testing/draft, computes spark from paper trades or backtest log
- `StratTable.tsx` now accepts `EnrichedStrategy[]` (not `StrategyStat`); call `timeAgo(row.updatedAt)` (not `row.updated`)
- `/api/portfolio/equity?window=` — time-series endpoint for portfolio area chart (N sampled points across running/stopped sessions)

## i18n system (added July 2026)
- `src/lib/i18n/dictionaries.ts` — en/fr/zh string tables keyed by dot-namespace (e.g. `"nav.portfolio"`)
- `src/lib/i18n/I18nProvider.tsx` — context provider + `useT()` hook (returns translation fn) + `useLang()` hook (returns lang + setter)
- `src/app/Providers.tsx` — client-side root provider wrapper; imported in `layout.tsx` to wrap `{children}`
- `GlobalNav` removed its own local lang state; reads from `useLang()` in I18nProvider
- All chrome strings in page.tsx, strategies/page.tsx, markets/page.tsx, StratTable.tsx, GlobalNav use `t("key")` calls
- Lang persists to localStorage under key `qb_lang`

## Workspace shell layout (after July 2026 redesign)
- StrategyCanvas + NodePalette now live exclusively in `GraphEditorOverlay` (full-screen modal)
- Right rail: AiBuilderPanel (always open) + StrategyLogicPanel (collapsible) at bottom
- Center: Backtest/Paper tab bar at top + kept-mounted panels below
- `aiOpen` state removed; overlay controlled by `graphEditorOpen` state
- Drawer resize (drawer height/collapsed states) removed in favor of fixed flex layout
- `handleApplyDraft` auto-opens the overlay (`setGraphEditorOpen(true)`) so StrategyCanvas is mounted to process the save request key

**Why:** July 2026 UI redesign consolidated the workspace; canvas moved to overlay to give more screen space to backtest/paper results and the AI builder.
**How to apply:** When extending StrategyWorkspace, note that StrategyCanvas is only mounted when graphEditorOpen=true. Any action that increments saveRequestKey should also setGraphEditorOpen(true) to ensure the canvas processes it.
