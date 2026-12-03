# Architecture

## Overview

QuantBlocks is a full-stack Next.js application. Frontend and API routes run in the same process. Paper trading advances by client polling by default; sessions started with `replaySpeed` may use a background paper worker for accelerated replay.

```
┌─────────────────────────────────────────────────────────────────────┐
│  Browser                                                            │
│  ┌──────────────┐  ┌──────────────┐  ┌────────────────────────┐    │
│  │ StrategyCanvas│  │ BacktestPanel │  │ PaperTradingPanel      │    │
│  │ (React Flow)  │  │ (poll run)    │  │ (poll session+trades)  │    │
│  └──────┬───────┘  └──────┬───────┘  └──────────┬─────────────┘    │
│         │                 │                      │                  │
└─────────┼─────────────────┼──────────────────────┼──────────────────┘
          │                 │                      │
          ▼                 ▼                      ▼
┌─────────────────────────────────────────────────────────────────────┐
│  Next.js (App Router)                                               │
│  ┌─────────────────────────────────────────────────────────────────┐│
│  │ API Routes: /api/strategies, /api/backtests, /api/paper,         ││
│  │             /api/backtests/:runId/export,                        ││
│  │             /api/ai/translateStrategy,                           ││
│  │             /api/market-data/{candles,ingest,coverage,jobs,      ││
│  │                               funding-rates,open-interest,       ││
│  │                               liquidations,long-short-ratios}    ││
│  │             /api/strategies/:id/{bars,backtests,paper/start,session}││
│  └─────────────────────────────────────────────────────────────────┘│
│  ┌───────────────┐ ┌─────────────────┐ ┌──────────────────────────┐ │
│  │ lib/strategy  │ │ lib/backtest    │ │ lib/market-data          │ │
│  │ validator     │ │ backtest.ts     │ │ providers/{ccxt,base,    │ │
│  │ graphTypes    │ │ data-loader.ts  │ │          coinglass}      │ │
│  │ engine/*      │ │ metrics.ts      │ │ ingestion/{historical,   │ │
│  │               │ │ funding.ts      │ │  funding-rate,oi,        │ │
│  └───────────────┘ └─────────────────┘ │  liquidation,long-short, │ │
│  ┌───────────────┐                     │  quality}                │ │
│  │lib/indicators │                     │ storage/timescale.repo   │ │
│  │registry (19)  │                     └──────────────────────────┘ │
│  │builtins/*     │                                                   │
│  └───────────────┘                                                   │
└─────────────────────────────────────────────────────────────────────┘
          │                                         │
          ▼                                         ▼
┌──────────────────────────┐      ┌──────────────────────────────────┐
│  Prisma → PostgreSQL     │      │  TimescaleDB (same PG instance)  │
│  Strategy, BacktestRun,  │      │  candles hypertable              │
│  Trade, PaperSession,    │      │  funding_rates hypertable        │
│  PaperTrade, IngestionJob│      │  open_interest hypertable        │
│                          │      │  liquidations hypertable         │
│                          │      │  long_short_ratios hypertable    │
└──────────────────────────┘      └──────────────────────────────────┘
```

## Frontend Modules

| Module | Path | Responsibility |
|--------|------|----------------|
| StrategyWorkspace | `components/strategy/StrategyWorkspace.tsx` | Layout, interval strip, tabs, apply/cancel draft |
| StrategyCanvas | `components/strategy/StrategyCanvas.tsx` | React Flow graph, autosave, node types |
| StrategyLogicPanel | `components/strategy/StrategyLogicPanel.tsx` | Logic / node-editing side panel |
| AiBuilderPanel | `components/strategy/AiBuilderPanel.tsx` | AI strategy builder; sends prompt, applies draft |
| AiDraftCard | `components/strategy/AiDraftCard.tsx` | Review/apply UI for AI-generated draft |
| GraphEditorOverlay | `components/strategy/GraphEditorOverlay.tsx` | Overlay controls on the canvas |
| NodePalette | `components/strategy/NodePalette.tsx` | Drag-to-add node palette |
| BacktestPanel | `components/strategy/BacktestPanel.tsx` | Run backtest, 10-card metrics grid, equity chart, trades table, Export CSV |
| PaperTradingPanel | `components/strategy/PaperTradingPanel.tsx` | Start/stop/reset, poll session+trades, chart; auto-resume via GET paper/session; Replay From date |
| TwoPaneChart | `components/strategy/TwoPaneChart.tsx` | Candlestick/line + equity, markers, streaming; bucketed bars for long date ranges |
| ChartIntervalSelector | `components/strategy/ChartIntervalSelector.tsx` | Segmented interval strip (price display timeframe, independent of execution timeframe) |
| MarketDataPage | `app/market-data/page.tsx` | Coverage dashboard: candles, funding rates, OI, liquidations, long/short ratios, jobs |
| MarketsPage | `app/markets/page.tsx` | Markets browser |
| PortfolioPage | `app/portfolio/` | Portfolio overview and equity tracking |
| nodeTypes | `components/strategy/nodeTypes/` | React Flow node components per graph type |

## Backend / API Modules

| Layer | Path | Responsibility |
|-------|------|----------------|
| Strategies API | `app/api/strategies/route.ts`, `[id]/route.ts` | CRUD strategies; POST requires `name` only; PUT saves graph without validation (backtest/AI validate at run time) |
| Bars API | `app/api/strategies/[id]/bars/route.ts` | Real candles from TimescaleDB; synthetic fallback |
| Backtests API | `app/api/strategies/[id]/backtests/route.ts` | POST creates run; loads real candles via BacktestDataLoader |
| Paper API | `app/api/strategies/[id]/paper/{start,session}`, `app/api/paper/[sessionId]/*` | Session lifecycle + mount resume |
| Market data candles | `app/api/market-data/candles/route.ts` | GET candles from TimescaleDB |
| Market data ingest | `app/api/market-data/ingest/route.ts` | POST triggers ingestion (candle / funding_rate / open_interest) |
| Market data coverage | `app/api/market-data/coverage/route.ts` | GET summary of all stored series |
| Ingestion jobs | `app/api/market-data/jobs/route.ts` | GET recent IngestionJob records |
| Funding rates | `app/api/market-data/funding-rates/route.ts` | GET query + POST ingest |
| Open interest | `app/api/market-data/open-interest/route.ts` | GET query + POST ingest |
| AI translate | `app/api/ai/translateStrategy/route.ts` | Calls `claude-sonnet-4-6`; validates with `validateGraph()`; one self-correction retry; requires `ANTHROPIC_API_KEY` |

## Market Data Layer

```
CCXT (Binance / Bybit / OKX USDT-perp)         Hyperliquid REST
    └── CCXTProvider                               └── NativeHyperliquidProvider
          ├── fetchCandles()                             ├── fetchCandles()
          ├── fetchFundingRates()                        ├── fetchFundingRates()
          └── fetchOpenInterest()                        └── fetchOpenInterest() → []

CoinGlass REST (public v2 API)                  ← standalone, not a MarketDataProvider
    └── CoinGlassProvider  (requires COINGLASS_API_KEY)
          ├── fetchLiquidations(symbol, timeframe) → Liquidation[]
          └── fetchLongShortRatios(symbol, timeframe) → LongShortRatio[]
          TF mapping: { "1h": 0, "4h": 1, "1d": 3 }  (timeType integer)
          Rate limit: ~30 req/min on free tier

Registry (providers/registry.ts)
  exchange === 'hyperliquid' → NativeHyperliquidProvider
  otherwise                 → CCXTProvider

HistoricalDataIngestionService (candles)
  ├── GapDetector      — find missing candle ranges
  ├── QualityChecker   — validate OHLC, volume, spikes
  ├── RateLimiter      — sliding window, 70% of exchange RPM
  └── TimescaleRepository.insertCandles()

FundingRateIngestionService  → TimescaleRepository.insertFundingRates()
OpenInterestIngestionService → TimescaleRepository.insertOpenInterest()
LiquidationIngestionService  → TimescaleRepository.insertLiquidations()    (ON CONFLICT DO NOTHING)
LongShortRatioIngestionService → TimescaleRepository.insertLongShortRatios() (ON CONFLICT DO NOTHING)

WebSocket live ingestion (ws-ingest.job.ts)
  Binance USDT-M kline stream (native Node.js WebSocket)
  --timeframe accepts a comma-separated list (e.g. "1m,5m,15m"); default "1m"
  Subscribes to cartesian product of symbols × timeframes in one combined stream
  Each candle's timeframe is read from k.i (the payload), not a module-level var
  → TimescaleRepository.insertCandles() on each closed candle
  → Redis publish on candleChannel("binance", symbol, tf) per closed candle

                │
                ▼
        TimescaleDB hypertables:
          candles, funding_rates, open_interest,
          liquidations, long_short_ratios

BacktestDataLoader.load()
    └── TimescaleRepository.queryCandles()
          → coverage ≥ 80%: return real candles
          → else: throw InsufficientDataError → fallback to SAMPLE_CANDLES

Paper trading real-bar replay
    └── TimescaleRepository.queryCandles(after=barCursor, limit=5)
          → feed real closed candles to strategy engine per poll
```

## Data Quality Pipeline

Every batch of candles from CCXT passes through `QualityChecker` before insert:
- OHLC consistency (`high ≥ max(open,close)`, `low ≤ min(open,close)`)
- Negative / zero prices
- Zero / negative volume
- Price spikes > 15% vs previous bar

Issues are logged as warnings but do **not** block ingestion. Aggregated `QualityReport` is returned in `IngestionResult`.

## Persistence Model

- **Strategy**: nodes, edges (JSON); instrument, timeframe.
- **BacktestRun**: status, metrics, log (equityCurve, debugEvents, dataSource, dataSourceLabel, quality).
- **Trade**: runId, side, entry/exit, qty, pnl.
- **PaperSession**: status, engineState (JSON), equity, position, `useRealBars` (always true on new sessions), `barCursor` (DateTime? — last replayed candle open_time).
- **PaperTrade**: sessionId, side, qty, entry/exit, pnl.
- **IngestionJob**: exchange, symbol, timeframe, dataType, status, rowsInserted, meta.
- **candles** (TimescaleDB): exchange, symbol, timeframe, open_time → OHLCV.
- **funding_rates** (TimescaleDB): exchange, symbol, funding_time, funding_rate, mark_price.
- **open_interest** (TimescaleDB): exchange, symbol, timeframe, ts, open_interest, open_interest_value.
- **liquidations** (TimescaleDB): ts, symbol, timeframe, source, buy_liq_usd, sell_liq_usd. (CoinGlass global bars)
- **long_short_ratios** (TimescaleDB): ts, symbol, timeframe, source, long_ratio, short_ratio, long_short_ratio. (CoinGlass account ratios)

## Strategy Graph Flow

1. **Save**: StrategyCanvas → PUT `/api/strategies/:id` → Prisma update (no graph validation; supports incremental edits and empty canvas).
2. **Create**: `/strategies` → POST `/api/strategies` with `{ name }` (optional empty `nodes`/`edges`) → redirect to workspace.
3. **Backtest**: BacktestPanel → POST `/api/strategies/:id/backtests` → `validateGraph` → `BacktestDataLoader.load()` → real candles (or SAMPLE_CANDLES fallback) → `runBacktest` → trades persisted.
4. **Paper resume**: PaperTradingPanel mount → GET `/api/strategies/:id/paper/session` → if running, re-attach polling; if stopped, show snapshot + trades.
5. **Paper**: POST `/api/strategies/:id/paper/start` with optional `{ replayFrom, replaySpeed }` → PaperSession. Normal sessions advance by client poll; `replaySpeed` requests worker-mode replay and lets the background worker advance the session until it catches up to the live edge.

## Separation of Concerns

**Live trading** (`src/lib/live/`, `live-worker.job.ts`) reuses the strategy engine through a shadow paper session and talks to exchanges only through the `ExecutionVenue` interface. Only the live worker sends orders. See `LIVE_TRADING.md`.

| Concern | Location |
|---------|----------|
| UI | `app/strategies/page.tsx`, `components/strategy/*`, `app/market-data/page.tsx` |
| Route handlers | `app/api/*` |
| Engine logic | `lib/strategy/engine/*`, `lib/backtest/backtest.ts` |
| Metrics computation | `lib/backtest/metrics.ts` |
| Funding cost per bar | `lib/backtest/funding.ts` |
| Validation | `lib/strategy/validator.ts` (backtest + AI translate); `compileGraph` at paper poll; save/create routes do not validate |
| Market data fetch | `lib/market-data/providers/ccxt.provider.ts` |
| CoinGlass data fetch | `lib/market-data/providers/coinglass.provider.ts` |
| Data quality | `lib/market-data/ingestion/quality-checker.ts` |
| Candle ingestion | `lib/market-data/ingestion/historical-service.ts` |
| Funding rate ingestion | `lib/market-data/ingestion/funding-rate-service.ts` |
| OI ingestion | `lib/market-data/ingestion/open-interest-service.ts` |
| Liquidation ingestion | `lib/market-data/ingestion/liquidation-service.ts` |
| Long/short ratio ingestion | `lib/market-data/ingestion/long-short-service.ts` |
| TimescaleDB access | `lib/market-data/storage/timescale.repo.ts` |
| Backtest data loading | `lib/backtest/data-loader.ts` |

## Indicator System

`src/lib/indicators/` contains 19 built-in indicators registered via `registry.ts`:

| Category | Indicators |
|---|---|
| Trend / overlap | SMA, EMA, WMA, Supertrend |
| Momentum | RSI, MACD, Stochastic, CCI, ROC, Momentum, ElderRay |
| Volatility | ATR, Bollinger Bands, Keltner Channel, Donchian Channel |
| Volume | OBV, VWAP |
| Price levels | PrevHL (previous high/low) |
| Trend strength | ADX |

Each `IndicatorDefinition` has `id`, `display` (`"overlay"` or `"separate"`), named multi-outputs, `warmup`, and JSON-serializable `step(state, bar)`. The engine calls `registry.get(id).step()` for `"indicator"` node types — this is the seam ML models will also use (see `ROADMAP.md`).

The engine computes all indicators every bar. Indicator subplot panes in the chart are the next planned feature (Phase 1 of `ROADMAP.md`) and are almost entirely a frontend + read-API task.

## Bars API — Ranged Bucketing

For backtest chart rendering over long date ranges (`GET /api/strategies/[id]/bars?start=...&end=...`), the bars route uses `queryBucketedCandles` in `timescale.repo.ts` instead of the raw `queryCandles`. It calls TimescaleDB's `time_bucket()` with `first()/last()/max()/min()/sum()` aggregates to resample the full range into ≤ ~2,000 bars server-side, with no row cap. This prevents the chart from truncating at the 50k-row limit and ensures all trade signals have a matching bar.

For non-ranged requests (paper seeding, live preview), the original `queryCandles({ limit })` path is used unchanged.

## Known Limitations

1. **Poll-driven paper advancement by default**: Paper trading advances only when a client polls unless the session was started with `replaySpeed`, in which case a background paper worker advances it at the requested rate until the live edge is reached. Concurrent tabs use optimistic locking with up to 3 server-side retries per poll.
2. **No real-time feed**: Paper replays historical candles from TimescaleDB; it is not driven by a live WebSocket stream.
3. **Ingestion required for paper**: No synthetic fallback; sessions stall if no candles exist for the strategy instrument.
4. **AI quality**: LLM output is non-deterministic; the retry loop handles most validation failures but exotic prompts may still return a 422.
5. **OI availability**: `fetchOpenInterestHistory` is not supported on all CCXT exchanges; service records failure without throwing.
6. **No per-user auth**: All strategies and sessions are unscoped. Per-user auth (wallet connect, SIWE) is Phase 4 of the roadmap.
