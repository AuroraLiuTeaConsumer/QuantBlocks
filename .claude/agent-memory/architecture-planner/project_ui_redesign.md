---
name: ui-redesign-2026-06
description: QuantBlocks UI redesign initiative — violet rebrand, new Portfolio home + Markets pages, workspace reorg, i18n deferred
metadata:
  type: project
---

Aurora is upgrading QuantBlocks to a new design (prototype lived under scratchpad
`ui-prototype/design_handoff_home_markets_workspace/QuantBlocks Redesign.html`).

**Scope split agreed:** implement pure UI now; defer anything needing new backend
data to root `TODO.md`.

Key decisions:
- Accent rebrands blue `#2962ff` → violet `#7c3aed`. Tokens live in `src/app/globals.css`;
  Tailwind maps them (`accent`, `accent-bg`, `accent-border`, `ink-*`, `line*`, `surface*`,
  `profit`, `loss`, `warn`, `indicator`) in `tailwind.config.ts`. Many inline
  `rgba(41,98,255,…)` shadows exist in components — update opportunistically.
- Routing: `/` becomes the Portfolio home (was a bare landing); new `/markets` page replaces
  the dead "Market Data" nav item; `/market-data` (dark data-coverage dashboard) stays but
  leaves the nav. Nav = Portfolio(`/`) · Strategies(`/strategies`) · Markets(`/markets`).
- No shared nav existed; a client `GlobalNav` is added per-page (NOT in root layout) so the
  full-screen workspace keeps its own header.
- Real chart is `TwoPaneChart` (lightweight-charts, dark themed) inside BacktestPanel/
  PaperTradingPanel — those stay as the workspace "terminal". The prototype's hoisted
  always-visible SVG CandleChart + OHLC price bar is deferred (needs standalone bars + live
  ticker). Workspace redesign = shell/right-rail reorg only.

**Why:** [[timeframe-model]] already made backend fully tf-parametric; this initiative is the
frontend/UX layer on top. **How to apply:** when asked to extend the redesign, check `TODO.md`
first — launched/testing status, portfolio aggregates, live markets, per-strategy P&L, and
instrument-on-create (`POST /api/strategies` hard-codes BTC-PERP) are the known backend gaps.
