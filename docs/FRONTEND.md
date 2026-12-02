# Frontend

## Major React Components

| Component | Path | Purpose |
|-----------|------|---------|
| Strategies list | `app/strategies/page.tsx` | List strategies; **New Strategy** inline form → POST `/api/strategies` → redirect to workspace |
| StrategyWorkspace | `components/strategy/StrategyWorkspace.tsx` | Main layout, header, interval strip, draft banner, backtest/paper tabs |
| StrategyCanvas | `components/strategy/StrategyCanvas.tsx` | React Flow canvas, autosave (1.5s debounce), node types |
| StrategyLogicPanel | `components/strategy/StrategyLogicPanel.tsx` | Logic / node-editing side panel |
| AiBuilderPanel | `components/strategy/AiBuilderPanel.tsx` | AI strategy builder panel; sends prompt, applies draft |
| AiPromptPanel | `components/strategy/AiPromptPanel.tsx` | Legacy AI prompt textarea |
| AiDraftCard | `components/strategy/AiDraftCard.tsx` | Card UI for reviewing/applying an AI-generated draft |
| GraphEditorOverlay | `components/strategy/GraphEditorOverlay.tsx` | Overlay controls on the React Flow canvas |
| NodePalette | `components/strategy/NodePalette.tsx` | Drag-to-add node palette for the canvas |
| BacktestPanel | `components/strategy/BacktestPanel.tsx` | Run backtest, 10-card metrics grid, equity chart, trades table, Export CSV |
| PaperTradingPanel | `components/strategy/PaperTradingPanel.tsx` | Auto-resume on mount (GET paper/session), Start/Stop/Reset, replay-from date, poll session+trades, TwoPaneChart (streaming) |
| TwoPaneChart | `components/strategy/TwoPaneChart.tsx` | Top: candlestick or price line; bottom: equity. Markers, crosshair sync; bucketed bars for long date ranges |
| ChartIntervalSelector | `components/strategy/ChartIntervalSelector.tsx` | Segmented interval strip for the displayed price bar timeframe (independent of strategy execution timeframe) |
| StrategyChart | `components/strategy/StrategyChart.tsx` | Single-pane chart (auxiliary) |
| EquityChart | `components/strategy/EquityChart.tsx` | Equity-only line chart |
| PaperEquityChart | `components/strategy/PaperEquityChart.tsx` | Equity chart with streaming append |
| nodeTypes/* | `components/strategy/nodeTypes/` | PriceNode, RsiNode, CompareNode, OpenPositionNode, etc. |
| Markets page | `app/markets/page.tsx` | Markets browser |
| Portfolio page | `app/portfolio/` | Portfolio overview and equity tracking |
| Market data dashboard | `app/market-data/page.tsx` | Coverage dashboard: candles, funding rates, OI, liquidations, L/S ratios, jobs |

## Panel System

- **Left**: AiPromptPanel (fixed width ~320px)
- **Center**: StrategyCanvas (flex-1)
- **Bottom**: Tab bar (Backtest | Paper Trading); content switches per tab
- Draft banner appears above canvas when AI draft is ready; Apply/Cancel

## Chart Integration

- **Backtest**: `TwoPaneChart` with `bars`, `equity`, `trades`; mode=`backtest`. Bars from `/api/strategies/:id/bars` — real candles from TimescaleDB when available, synthetic fallback otherwise.
- **Paper**: `TwoPaneChart` with `streaming`, mode=`paper`. Candlestick series seeded via `initBars` (`GET /api/strategies/:id/bars?end=<barCursor>`, anchored to the replay start — *not* "now", see `docs/PAPER_TRADING.md#chart-seeding`), then streamed via `appendEquity` / `appendBar` on poll. Markers updated from trades.
- **Lightweight Charts v5**: CandlestickSeries, LineSeries, createSeriesMarkers; crosshair sync between panes.

## Backtest Panel Behavior

1. Click "Run Backtest" → POST `/api/strategies/:id/backtests`
2. If response has `status=completed` → show metrics, chart, trades immediately
3. Else → poll GET `/api/backtests/:runId` every 1.5s until completed/failed
4. On complete: fetch trades, fetch bars (for candlestick), show TwoPaneChart
5. Equity curve from `run.log.equityCurve` or built from trades
6. Uses `runStrategyIdRef` / `runStrategyTimeframeRef` to avoid races when switching strategies

## Paper Trading Panel Behavior

1. **On mount**: GET `/api/strategies/:id/paper/session` — spinner while checking; if `running`, set session + start polling; if `stopped`, set session + fetch trades; 404 → idle
2. Click "Start" → POST `/api/strategies/:id/paper/start` with optional `{ replayFrom }`
3. While running: poll GET `/api/paper/:sessionId` (1s), GET `/api/paper/:sessionId/trades` (3s)
4. On each session poll: `appendFromSnapshot` streams equity/price to chart
5. On trades poll: `syncMarkersFromTrades` adds entry/exit markers
6. Stop → POST stop; Reset → POST reset, clears chart
7. Replay-from date picker shown when not running (no synthetic mode toggle)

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
- Chart streaming uses refs; if TwoPaneChart unmounts during poll, append calls no-op.
- Error boundaries added (`ErrorBoundary.tsx`): wraps StrategyCanvas, AiBuilderPanel, BacktestPanel, PaperTradingPanel independently in `StrategyWorkspace`; Next.js `error.tsx` covers `/strategies`, `/strategies/[id]`, `/market-data` routes.

## Unified execution navigation (December 2026)

`StrategyWorkspace` owns the shared `ExecutionTabs` for every strategy. The
single-market backtest/paper panels no longer render duplicate tab controls.
`MarketSelector` is shared by the Strategies creation form and portfolio settings;
creation supports single-market graph strategies or multi-market portfolios with
explicit symbols or an all-stored universe. Existing portfolios open by their own
ID with stored settings and their latest completed backtest. Portfolio paper
controls use the same endpoint family and display combined equity, positions,
costs and rebalance history. On narrow viewports the settings rail stacks below
results instead of squeezing the main panel out of view.

Custom indicators (December 2026): the strategy header opens `IndicatorLibrary`
for Python editing, AI generation, preview and snapshot attachment. `ResearchChart`
is shared by the single-market indicator view, library previews and multi-market
workspace, with market selection, built-in toggles, price overlays and separate
panes. Cross-market authoring now includes a Python portfolio option with code,
warmup and per-market weight cap controls.

Custom indicator creation is exposed in the strategy toolbar as **Create indicator · Python / AI** and in the graph palette. The palette lists reusable and attached indicators; dragging one creates a versioned Python indicator node with editable parameters and output ports. Multi-market strategies expose **Edit Python strategy** in the same toolbar, opening and focusing the portfolio code editor.
