# Frontend

## Layout (Hyperliquid-style redesign, December 2026)

Design reference: the "QuantBlocks UI redesign" design canvas. Tokens live in
`app/globals.css` (`:root`) and are mapped in `tailwind.config.ts`: flat white
panels on a `#eff1f1` canvas, one teal accent (`--accent` fill, `--accent-ink`
text), sage (`--sage*`) for paper sessions and cautions, red only for losses and
hard failures, Inter at regular weight with tabular figures, JetBrains Mono for code.

- **App shell** (`app/layout.tsx`): `GlobalNav` (top bar: Portfolio · Strategies ·
  Markets, ⌘K search, New strategy, language) and `StatusBar` (API / feed status).
- **New strategy** (`components/new-strategy/`): one dialog opened from anywhere via
  `useNewStrategy()`. AI-first: a prompt, markets (one market = single-market
  strategy, several = portfolio), timeframe, optional name. The prompt is handed to
  the workspace AI builder through `sessionStorage` (`AI_SEED_KEY`).
- **Stage vocabulary** (`components/portfolio/stage.ts`): Draft → Backtested → Paper →
  Live. A running paper session is "Paper", never "Launched"; nothing is Live yet.

## Strategy workspace

Three columns, the same for single-market and multi-market strategies:

| Region | Component | Content |
|--------|-----------|---------|
| Stat bar | `workspace/StatBar.tsx` | Name (rename / delete / switch), stage, key numbers incl. **Sharpe IS → OOS** and the overfit check |
| Chart | `workspace/ChartPanel.tsx` | `MultiPaneChart` (`hideEquity`) for the last backtest or the paper replay; Funding tab |
| Trade records | `workspace/RecordsColumn.tsx` | Backtest / Paper / Live tabs (rebalances for portfolios) |
| Results dock | `workspace/ResultsDock.tsx` | Performance (equity with out-of-sample shading, **in-sample vs out-of-sample table**, expandable overfit chip), Positions, Paper session, Logs |
| Editor rail | `workspace/EditorRail.tsx` | Strategy (AI · Graph · Python — three editors of one strategy, AI default), Indicators, Setup; run block (Run backtest, paper, Go live · soon) |

Logic is in headless hooks so the layout can split it across columns:
`workspace/useBacktestRun.ts` (formerly BacktestPanel; also restores the latest
completed run on mount and sends `trainFraction`) and `workspace/usePaperSession.ts`
(formerly PaperTradingPanel). `SingleMarketLayout.tsx` composes them;
`cross-market/CrossMarketWorkspace.tsx` renders the same regions for portfolios.

### In-sample vs out-of-sample

`lib/backtest/overfit.ts` turns a run's split into comparable rows (annualised
return, Sharpe, drawdown, win rate, profit factor, trades/month) and a verdict:
fails (OOS Sharpe ≤ 0), likely overfit (≥ 50% Sharpe drop), decay (≥ 25%), holds,
or neutral (no split, no in-sample edge, < 5 OOS trades). Single-market runs use
the engine's independent train/test segments (`log.split`). Portfolio runs do not
re-run segments, so `splitFromEquity` scores the two windows of one continuous
equity curve, and the UI says so. `GET /api/strategies` adds the same summary as
`oos` so lists and the portfolio home flag overfit strategies. The hold-out
fraction is chosen in Setup (stored per strategy in `localStorage`).

### Markets

`app/markets/page.tsx` (server) renders `MarketsView` (watchlist + detail panel)
and streams `DataCoverage` (the former `/market-data` dashboard) into the
"Data coverage" tab. `/market-data` redirects there.

## Phones (below the `md` breakpoint, 768px)

Laid out like a mobile trading app. The phone screens are on the design canvas
(M1–M9).

- **Shell.** `MobileHeader` and `MobileTabBar` (`components/nav/MobileNav.tsx`)
  replace `GlobalNav` and `StatusBar`. The tabs are Portfolio, Strategies,
  ✦ AI, Markets and More (`/more`: data coverage, feeds, live-trading status,
  language and recently deleted).
- **The ✦ tab.** On a strategy it fires `OPEN_AI_EVENT`, which opens that
  strategy's AI builder. Anywhere else it opens the New strategy sheet.
- **Workspace.** `SingleMarketLayout` and `CrossMarketWorkspace` switch on
  `useIsMobile()` and render `MobileWorkspace`, using the same hooks, so there
  is one backtest and one paper controller per strategy, never two.
  - The layout is a header, the headline return with the overfit pill, a
    swipeable stat strip, and the tabs Chart / Results / Trades (or
    Rebalances) / Rules.
  - A fixed action bar holds Run backtest, paper and Live.
  - Setup, Indicators and Live open in a bottom sheet.
  - Every tab stays mounted while hidden, so paper sessions and charts
    survive tab switches. The AI chat sheet also stays mounted.
- **Shared components.** `StrategyTable`, `MarketsView` and
  `NewStrategyDialog` render phone variants (row lists, a detail sheet, a
  bottom sheet) through responsive classes.
- **Inputs.** Form fields are 16px on phones, so iOS does not zoom in.
- **Testing on phones.** Run `npm run phone:build`, then
  `npm run phone:start`. That serves a production build on port 3010 on all
  interfaces. It uses its own `.next-phone` folder (`NEXT_DIST_DIR`), so it
  can run next to `npm run dev`.
  - Starting Next with a different `NEXT_DIST_DIR` adds that folder's types
    to `tsconfig.json`'s `include`. Don't commit that line.

## State Management Patterns

- **Local useState** for panels (run, session, trades, metrics, etc.)
- **Refs** for mounted check, poll timers, strategyId/timeframe for race avoidance
- **No global store**; no Zustand/Redux
- Parent (StrategyWorkspace) passes `disableRun` when canvas is saving or draft is pending apply

## Polling Lifecycle

- **Backtest**: `POLL_INTERVAL_MS = 1500`; stops when run completed/failed
- **Paper**: Session 1s, trades 3s; stops when status !== "running"
- Cleanup in `useEffect` return: clearInterval, set `mountedRef = false` to avoid setState after unmount

## Known Frontend Limitations

- Switching away and back re-runs mount resume (GET paper/session); chart state is not restored from prior poll buffers.
- Multiple tabs polling the same session rely on server-side lock retries; occasional poll may return a slightly stale snapshot until the next interval.
- Backtest bars may be unavailable (`barsUnavailable`); chart shows equity only.
- Draft apply triggers save with `initialNodes/initialEdges`; depends on sync order of `setAppliedGraph` and canvas props.
- Chart streaming uses refs; if the paper MultiPaneChart unmounts during poll, append calls no-op.
- Error boundaries added (`ErrorBoundary.tsx`): wraps the AI builder in `StrategyWorkspace`; Next.js `error.tsx` covers `/strategies` and `/strategies/[id]`.


## Custom indicators

The editor rail's Indicators panel lists the strategy's chartable indicators
(toggle panes) and attached custom indicators; **Create indicator** opens
`IndicatorLibrary` for Python editing, AI generation, preview and attachment. The
graph editor palette lists reusable and attached indicators; dragging one creates a
versioned Python indicator node with editable parameters and output ports.
Portfolio strategies use them from Python via `indicator("id", series)`.
