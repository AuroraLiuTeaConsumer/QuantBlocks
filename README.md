# QuantBlocks

Strategy research + backtesting + paper execution workspace for crypto perpetual trading.
Vision: **TradingView + Hyperliquid + AI Strategy Builder**.

## Product Vision

- **Visual Strategy Editor**: React Flow graph editor for drag-and-drop strategy design.
- **AI Strategy Draft**: Natural-language prompt → strategy graph (stub; LLM integration planned).
- **Backtesting**: Historical run against real market data from Binance via CCXT, stored in TimescaleDB. Falls back to a synthetic 60-bar dataset when no real data is ingested. Orders fill at the next bar's open (no lookahead), and every run is also scored on a 70/30 train/test split so you can see how much of the result survives on unseen data.
- **Cross-Market Backtesting**: Strategies that rank a whole universe of perps and hold many of them at once, long and short — betting-against-beta ships as the first one. See [docs/CROSS_MARKET.md](docs/CROSS_MARKET.md).
- **Paper Trading**: Poll-based replay of real TimescaleDB candles (requires ingestion).
- **Future**: Hyperliquid native adapter, live WebSocket feed, Redis pub/sub.

## Current Milestone Status

| Milestone | Status | Notes |
|-----------|--------|-------|
| M1 Strategy Canvas | ✅ Done | React Flow graph editor, all node types |
| M2 AI Strategy Draft | ✅ Done | Stub translator — always returns RSI strategy |
| M3 Backtest (shared engine) | ✅ Done | Single engine for backtest + paper; fees, slippage, metrics |
| M3.5 Chart Upgrade | ✅ Done | TwoPaneChart: candlestick + equity, markers, crosshair sync |
| M4 Paper Trading | ✅ Done | Session lifecycle, real-bar replay, auto-resume on panel mount |
| **M5 Real Market Data** | ✅ Done | TimescaleDB hypertable, CCXT ingestion, BacktestDataLoader |
| **M6 Data Quality & Coverage** | ✅ Done | Funding rates, open interest, quality checker, coverage dashboard, multi-exchange |
| **M7 Market Data Infra** | ✅ Done | Hyperliquid native provider, WebSocket live ingestion, CoinGlass derivatives |
| **M8 Cross-Market Research** | ✅ Done | Universe discovery, aligned panels, portfolio engine, betting-against-beta |

## Stack

| Layer | Tech |
|-------|------|
| Frontend | Next.js 15 (App Router), React 19, TypeScript (strict), Tailwind CSS |
| Graph Editor | @xyflow/react (React Flow) |
| Charts | Lightweight Charts v5.1.0 |
| Validation | Zod |
| App database | PostgreSQL + Prisma |
| Market data store | TimescaleDB (same PostgreSQL instance, raw SQL hypertable — candles, funding_rates, open_interest) |
| Market data fetch | CCXT (Binance, Bybit, OKX perpetuals); native REST for Hyperliquid |
| Live candle feed | Native Node.js 22+ WebSocket → Binance USDT-M futures kline stream |
| Data access | `pg` Pool (TimescaleDB); Prisma (app tables) |
| Engine | Custom strategy runtime (`lib/strategy/engine`) |

## 受邀内测部署

共享工作区使用独立的 [内测部署手册](docs/BETA_DEPLOY.md) 和 compose.beta.yml，涵盖数据库迁移、后台服务、SSH 邀请、验收及恢复。以下为开发环境。

## Local Development

```bash
# 1. Install dependencies
npm install

# 2. Start TimescaleDB
docker-compose up -d

# 3. App database (Prisma tables)
cp .env.example .env        # set DATABASE_URL
npx prisma migrate dev
npx prisma db seed

# 4. Market data schema (TimescaleDB hypertable — run once)
npm run setup:timescale

# 5. Ingest real historical candles (Binance BTC/USDT:USDT 1h, 90 days)
npm run ingest

# 5b. Or backfill a whole universe for cross-market research
#     (~520 Binance crypto perps, daily bars since 2020 — a few minutes)
npm run ingest:universe -- --timeframe 1d --days 2500
npm run ingest:universe -- --timeframe 1d --days 2500 --funding --skipCandles
#     Add --includeDelisted to avoid a survivors-only universe
npm run universe              # see what the exchange lists vs what is stored

# 6. (Optional) Ingest funding rates and open interest
npm run ingest -- --dataType funding_rate
npm run ingest -- --dataType open_interest --timeframe 1h

# 7. (Optional) Start WebSocket live candle ingestion (Binance futures)
npm run ws:ingest
# Custom symbols/timeframe:
npm run ws:ingest -- --symbols BTCUSDT,ETHUSDT --timeframe 1m

# 8. Run
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

Steps 4–5 are required for paper trading and recommended for backtests; backtest falls back to a synthetic 60-bar sample if no real data is available.

## Database concurrency checks

Run `npm run test:paper-db` against the PostgreSQL instance configured by
`DATABASE_URL` (loaded from `.env.local` or `.env`). The database role must be
able to create schemas. The script creates a uniquely named isolated schema,
replays the application migrations there, and drops it in `finally`; existing
application tables and market data are not modified.

Checks cover concurrent and overlapping advances, database-triggered insert and
update failures, rollback/retry, and stop/reset races. Failures are injected by
PostgreSQL triggers, not mocked Prisma calls. A reset race uses explicit row locks
to enforce the problematic ordering. If the process is forcibly killed before
cleanup, its temporary schema starts with `paper_verify_`.

## Major Routes

| Route | Purpose |
|-------|---------|
| `/` | Home |
| `/strategies` | List strategies; **New Strategy** selects one or multiple trading markets |
| `/strategies/[id]` | Shared strategy workspace with Backtest / Paper Trading tabs; graph/Python for one market, portfolio settings and positions for multiple markets |
| `/cross-market` | Legacy link; redirects to `/strategies` |
| `/market-data` | Data coverage dashboard: candles, funding rates, open interest, ingestion jobs |

## Known Limitations

- **Slippage defaults to 0**: fills assume the reference price. Set `slippageBps` on a backtest
  request for a more honest number, especially on short timeframes.
- **Fixed position sizing**: `open_position` takes a fixed coin quantity. No leverage, margin or
  liquidation modelling — a perp position that would have been liquidated keeps running here.
- **Train/test is a single split, not walk-forward**: tune on train, read test sparingly. Repeated
  peeking at the test segment turns it back into in-sample data.

- **AI strategy**: Requires `ANTHROPIC_API_KEY`; LLM output is non-deterministic (one validation retry).
- **Paper execution on poll**: No background worker; engine advances only when the client tab is visible and polling. Replays TimescaleDB candles only — run `npm run ingest` first.
- **Replay speed**: At most 5 candles per poll (≈1 s interval) to keep the UI responsive.
- **Single instrument ingested by default**: Run `npm run ingest -- --symbol "ETH/USDT:USDT"` to add more,
  or `npm run ingest:universe` for a whole exchange.
- **Cross-market runs are survivors-only unless you say otherwise**: a universe backfilled without
  `--includeDelisted` contains only instruments the exchange lists today, which flatters any
  cross-sectional backtest. See [docs/CROSS_MARKET.md](docs/CROSS_MARKET.md).
- **No margin or liquidation modelling in cross-market runs either**: betting-against-beta levers its
  long leg above 1x by construction, and the engine reports the gross leverage it ran at rather than
  simulating a margin call.
- **No out-of-sample split for cross-market runs**: the train/test splitter cannot re-prime a panel's
  warmup per segment yet, so those runs are scored on one window.

## Roadmap

| Phase | Goal | Status |
|-------|------|--------|
| 1 | Real historical candles in backtest (CCXT → TimescaleDB) | ✅ Done |
| 2 | Funding rates, open interest, quality checks, multi-exchange, coverage dashboard | ✅ Done |
| 3 | Native Hyperliquid adapter, WebSocket live ingestion, real-bar paper trading | ✅ Done |
| 4 | CoinGlass derivatives data (liquidations, long/short ratios) | Planned |
| 5 | Redis pub/sub for live session broadcast, multi-session UI | Planned |
| 6 | Cross-market engine: universes, panels, portfolio backtests, betting-against-beta | ✅ Done |
| 7 | Walk-forward / out-of-sample scoring for cross-market runs | Planned |

### 持续真实行情（Binance / Hyperliquid）

`docker compose --profile live up -d --build market-data` 启动自动重启的采集服务。
它覆盖数据库中仍在交易的市场和全部 8 个周期，持久化补缺游标；首页与 Markets 页通过本地 API 展示真实报价。
首次历史补齐期间可在 Markets 查看进度、缺口和过期状态。运行方式、恢复边界及真实数据库验证见 [LIVE_MARKET_DATA.md](docs/LIVE_MARKET_DATA.md)。
