# TODO

## Resolved

| # | Issue | Resolution |
|---|-------|------------|
| 1 | Dual engine divergence | ✅ Unified — both backtest and paper use `lib/strategy/engine`; `compiler.ts` deleted |
| 2 | Bars are synthetic | ✅ Resolved for backtest/chart — TimescaleDB + CCXT ingestion live; synthetic fallback kept |
| 3 | Backtest uses fixed SAMPLE_CANDLES | ✅ BacktestDataLoader queries real candles with configurable date range |
| 12 | Funding rates ingestion | ✅ `FundingRateIngestionService` + `funding_rates` hypertable + API routes |
| 13 | Open interest ingestion | ✅ `OpenInterestIngestionService` + `open_interest` hypertable + API routes |
| 14 | Gap detection UI / coverage dashboard | ✅ `/market-data` server page showing candle/FR/OI series + job history |
| 15 | Data quality checks | ✅ `QualityChecker` validates OHLC, volume, price spikes per batch before insert |
| 16 | Multi-exchange ingestion | ✅ Bybit + OKX in EXCHANGE_CONFIGS + INSTRUMENT_MAP entries + CLI `--exchange` flag |
| 20 | Native Hyperliquid adapter | ✅ `NativeHyperliquidProvider` — REST candleSnapshot + fundingHistory endpoints |
| 21 | WebSocket live candle ingestion | ✅ `ws-ingest.job.ts` — Binance USDT-M kline stream, native Node.js WebSocket, auto-reconnect |
| 22 | Real-bar paper trading | ✅ Poll route always replays TimescaleDB candles via `barCursor`; synthetic random-walk removed; `useRealBars` always true on create |
| 24 | CoinGlass liquidations data | ✅ `CoinGlassProvider` + `LiquidationIngestionService` + `liquidations` hypertable + GET/POST API routes + CLI + coverage dashboard section |
| 25 | Aggregated long/short ratios across exchanges | ✅ `LongShortRatioIngestionService` + `long_short_ratios` hypertable + GET/POST API routes + CLI + coverage dashboard section |
| 27 | CoinGlass timeframe validation gap | ✅ `isCGTimeframe()` check added before job record creation in both API route and CLI; unsupported timeframes return 400/exit(1) instead of silently falling back to `1h` |
| 29 | Metrics: Sharpe, Sortino, Calmar, benchmark vs buy-and-hold | ✅ Phase 5 — `lib/backtest/metrics.ts`; all four added to `BacktestMetrics` and displayed in BacktestPanel (10-card grid) |
| 32 | Funding rate cost factored into backtest PnL | ✅ Phase 5 — `lib/backtest/funding.ts` `barFundingCost`; deducted per bar from equity; `fundingCostPaid` in metrics; best-effort DB load in backtest route |
| 35 | Export backtest results (CSV) | ✅ Phase 5 — `GET /api/backtests/:runId/export`; CSV with METRICS, TRADES, EQUITY_CURVE sections; "Export CSV" button in BacktestPanel |
| 7 | AI stub → real LLM | ✅ `POST /api/ai/translateStrategy` now calls `claude-sonnet-4-6`; system prompt covers all node types, handle names, and validation rules; `validateGraph()` check with one self-correction retry; requires `ANTHROPIC_API_KEY` env var |
| 8 | Strategy creation UX | ✅ "New Strategy" button + inline name form on `/strategies` already existed; unblocked by removing `validateGraph` from POST (blank canvas is valid) and PUT (canvas saves incremental states; backtest uses `validateGraph`, paper uses `compileGraph` at run time) |
| 6 | Session resume on tab switch | ✅ New `GET /api/strategies/:id/paper/session` returns most recent running/stopped session. `PaperTradingPanel` calls it on mount: running → resume polling; stopped → load trades. Brief spinner suppresses idle state during check. |
| 9 | Optimistic lock retry | ✅ `GET /api/paper/:sessionId` now retries up to 3 times on lock collision: re-fetches the session (fresh `updatedAt` + `barCursor`), replays bars from the new cursor, retries the `updateMany`. After all retries exhausted returns the latest DB snapshot; client retries on the next 1s poll interval. |
| 10 | Auth / rate limiting | ✅ `src/middleware.ts` — same-origin enforcement on all frontend routes; `x-api-key` required for `/api/market-data/ingest`, `/api/internal/*`, `/api/admin/*`; in-memory fixed-window rate limiting by route category (ai: 10/min, backtests: 20/min, paper-poll: 120/min, paper-control: 20/min, market-candles: 60/min, default: 60/min). Set `QUANTBLOCKS_API_KEY` env var to protect internal routes; omit in dev to allow without key. Replace `_rlStore` with Redis/Upstash and add NextAuth before multi-user deployment. |
| 11 | Error boundaries | ✅ `src/components/ErrorBoundary.tsx` — reusable class component (label + Retry); wraps StrategyCanvas, AiPromptPanel, BacktestPanel, PaperTradingPanel independently in `StrategyWorkspace`; Next.js `error.tsx` added for `/strategies`, `/strategies/[id]`, `/market-data` routes. |
| 17 | OI availability | ✅ `open-interest-service.ts` — `isUnsupportedError()` detects permanent capability gaps; `fetchWithRetry` skips retries for them; `ingest()` returns `{ rowsInserted: 0 }` (completed) instead of throwing (failed) when the exchange lacks `fetchOpenInterestHistory`. |
| 18 | Coverage dashboard refresh | ✅ `app/market-data/page.tsx` — `force-dynamic` prevents caching; `MarketDataRefresher.tsx` client component calls `router.refresh()` via `useTransition` every 30s + on button click; shows last-updated time and spinner. Resolves #38 too. |
| 19 | Quality report in BacktestPanel | ✅ `QualityReport` now stored in `BacktestRun.log.dataQuality` (captured during auto-ingest) and in `IngestionJob.meta` from both API route and CLI. `BacktestPanel` renders a compact quality row after metrics grid: bar count + per-issue breakdown (OHLC errors, negative prices, volume errors, price spikes) or "✓ Clean". |
| 42 | Live trading (Hyperliquid, Binance USDⓈ-M) | ✅ `src/lib/live/` — shadow-session evaluation, target-position executor, risk limits, exchange stop, drift halt, encrypted credentials, live worker, Live panel. See `docs/LIVE_TRADING.md` |

**Phase 5 summary**: extracted `computeMetrics` into `lib/backtest/metrics.ts`; added risk-adjusted ratios (Sharpe, Sortino, Calmar) and benchmark return; added per-bar funding cost via `lib/backtest/funding.ts` with best-effort DB load; added CSV export endpoint; expanded BacktestPanel metrics grid from 6 to 10 cards; no DB/Prisma schema changes required.

## Recent Fixes — Execution Realism

| # | Issue | Resolution |
|---|-------|------------|
| 39 | Fills happened at the signal bar's own close | ✅ `step` now queues edge-triggered orders in `state.pendingActions` and fills them at the NEXT bar's open, matching SPEC §8.2 and the loop already described in `docs/BACKTEST.md`. Backtest and paper both inherit it (one engine). |
| 40 | SL/TP could trigger on the entry bar using range that preceded the fill | ✅ Fixed structurally by #39: entries fill at `bar.open`, so the entry bar's whole range occurs at or after entry. `checkRisk` is a distinct phase that runs after fills, before graph evaluation. Regression tests cover both the phantom stop and the legitimate entry-bar stop. |
| 41 | Slippage was applied to reported prices but not to PnL | ✅ Moved into the engine (`StepOptions.slippageBps`), so fill prices, realized PnL and SL/TP levels are all computed from the same slipped price. `backtest.ts` no longer double-applies it. |
| 27 | Out-of-sample testing | ⚠️ Partial — `lib/backtest/split.ts` adds a train/test split (default 70/30, on by default for every run, with indicator warmup for the test segment) surfaced as a comparison table in `BacktestPanel`. Rolling walk-forward with multiple folds is still open. |

## Active / Known Limitations

| # | Issue | Impact | Notes |
|---|-------|--------|-------|
| 5 | Paper execution only on poll | Gaps when tab hidden | Accept limitation; worker mode available for replay with `replaySpeed` |
| 26 | CoinGlass cross-exchange OI | Incomplete derivatives data | Low priority |

## Roadmap

See `docs/ROADMAP.md` for the full architecture, risks, and implementation details for each phase.

| Phase | Feature | Effort | Notes |
|---|---|---|---|
| 1 | Indicator subplot panes | 1–2 days | Read API + MultiPaneChart refactor; engine already computes all indicators |
| 2 | More markets (ETH, SOL, …) | 1 day | Parameterize ingestion + ws-ingest; substrate already exists |
| 3 | ML blocks (PCA, RF, CNN) | 1–2 weeks | PCA+RF first (pure JS); CNN adds onnxruntime-node; via indicator registry |
| 4 | Wallet connect / auth (SIWE) | 3–5 days | User table + userId on all core tables + ownership guards |
| 5 | Live exchange trading | 2–4 weeks | ExchangeConnector + LiveSession; start Hyperliquid testnet, own wallet |

## Longer-Term / Nice-to-Have

| # | Item |
|---|------|
| 27 | Rolling walk-forward (multiple folds) — single train/test split is done, see above |
| 39 | Parameter sweeps with multiple-testing correction (a sweep over one split overfits the split) |
| 28 | Order simulation (limit orders, partial fills) |
| 31 | Async backtest runs (queue + poll for large datasets) |
| 33 | Dark/light theme toggle |
| 34 | Strategy templates / examples |
| 36 | Keyboard shortcuts for canvas |
| 37 | Mobile/responsive improvements |

## Unified market workflow — December 2026

- Resolved: single/multiple market creation now shares Strategies and one strategy URL.
- Resolved: shared Backtest / Paper Trading navigation, saved portfolio settings and latest results.
- Resolved: multi-market paper replay with persistent positions, costs, funding, restore,
  stop/reset and concurrency protection; equal-weight portfolio supports two-market starts.
- Remaining: autonomous portfolio worker, incremental market-history loading and bounded
  checkpoint archival for long-running large universes. See `CROSS_MARKET.md` for behavior
  and database verification commands.
