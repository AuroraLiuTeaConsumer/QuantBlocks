# Live Trading

Single-market strategies (graph or Python) can trade on **Hyperliquid** perps or
**Binance USDⓈ-M** futures, on testnet or mainnet. Everything is off by default.

## How it works

```
closed candles (TimescaleDB, from market:live)
        │
        ▼
shadow PaperSession (mode "live-shadow")      ← same engine as paper + backtest
        │  engine state + queued orders
        ▼
projectPosition(state, mark)                  ← target = position after queued fills
        │  × size multiplier, capped by limits
        ▼
live executor (one cycle / 5 s / session)     ← src/lib/live/executor.ts
        │  IOC orders for the difference only
        ▼
exchange (ccxt)                               ← src/lib/live/venues/ccxt-venue.ts
```

- **One engine.** The strategy is evaluated by a hidden paper session that goes
  through `advanceSession`. Live never re-implements strategy logic.
- **No one-bar lag.** The engine decides on a bar's close and paper fills at the
  next open. `projectPosition` (in the engine runtime) applies those queued
  orders, and the engine's SL/TP levels, at the current mark, so live trades at
  the bar boundary, which is when paper fills.
- **Target positions, not signals.** Each cycle compares the target with the
  position the exchange reports and sends only the difference. Restarts and
  missed fills heal on the next cycle.
- **One writer.** Only `npm run live:worker` sends orders. API routes write
  intent (`requestedAction`) and the worker carries it out. A Postgres advisory
  lock stops a second worker from starting.

## Enabling

```
LIVE_TRADING_ENABLED=true
LIVE_TRADING_TOKEN=<16+ random characters>     # operator token for every /api/live call
LIVE_SECRETS_KEY=<openssl rand -base64 32>     # encrypts stored exchange credentials
LIVE_TRADING_ALLOW_MAINNET=true                # optional; real money
```

Then run `npm run live:worker` (or `docker compose --profile live-trading up -d live-worker`;
the Docker image has no Python, so Python strategies need the worker on the host).
The live market-data collector (`market:live`) must be running so candles arrive.

**Do not enable on a shared or public deployment.** There are no per-user
accounts yet (see `middleware.ts`); the operator token is the only guard.

## Accounts

- **Hyperliquid:** the account address that holds funds, plus the private key of an
  *API wallet* approved for it. API wallets can trade but cannot withdraw.
- **Binance:** "testnet" means Binance **Demo Trading** (`demo-fapi.binance.com`), which replaced
  the futures testnet; keys from either site work. Use a futures-only API key with withdrawals disabled and an IP
  restriction. The account must be in **One-way Mode** (checked before arming).
- Credentials are AES-256-GCM encrypted in `LiveAccount.credentials` and never
  returned by any API. Changing `LIVE_SECRETS_KEY` makes them unreadable.
- Use a dedicated account or sub-account: the daily loss limit reads whole-account
  equity, and any position change not made by QuantBlocks halts the session.

## Arming a strategy

From the strategy workspace, **Live** panel. Arming:

1. checks the instrument is priced from the same exchange as the account
   (`BTC-PERP` → Binance, `BTC-PERP-HL` → Hyperliquid);
2. makes sure warm-up candles exist (ingests them if not);
3. checks the exchange: market exists, leverage allowed, **position on that symbol is flat**;
   then sets leverage;
4. creates the shadow session (warm-up replay of up to 500 bars, 7–90 days) and the
   live session in `warming`.

Mainnet requires typing `LIVE <instrument>`. Only one non-stopped session may exist
per account and symbol (partial unique index in the migration).

**Positions the strategy opened during warm-up are ignored**; live only follows
entries made after `armedAt`.

## Limits and safety

| Rule | Behaviour |
|------|-----------|
| Size multiplier | Target = engine qty (base units) × multiplier |
| Max position (USD), max leverage | Target clipped; never flips sign |
| Max slippage (bps) | IOC limit at mark ± bps; unfilled remainder is cancelled |
| Exchange stop % | Reduce-only stop-market resting on the exchange, replaced when size/entry changes (new placed before old cancelled) |
| Daily loss limit % | Whole-account equity vs UTC day start → flatten, then halt |
| Stale signals | Shadow not at the latest closed bar → hold the position, no new orders |
| Price sanity | Mark > 10% from the strategy's last close → no added exposure |
| Order rate | More than `maxOrdersPerMinute` → halt |
| Failures | 3 rejected / unfilled orders within 15 min → halt |
| Drift | Exchange position ≠ expected → **halt, no trading** (manual trade, liquidation) |
| Stop hit | Halt after accounting the fill |
| Unknown order (timeout) | Looked up by client order id before anything else; never resent blind; after 60 s not found → `missing` |
| Strategy edit / delete | Blocked while a live session is active; purge blocked if any live history |

Orders that reduce exposure are always allowed. Every refusal or state change
writes a `LiveEvent`.

## Session states

`warming` → `running` ⇄ `paused`; any → `halted` (needs operator **Resume**, which accepts
the current exchange position); **Close & stop** → `stopping` → `stopped`;
**Kill** → `stopping` → `halted` (flat). The UI flags a session whose worker has not
cycled for 30 s.

## Data model

`LiveAccount`, `LiveSession`, `LiveOrder` (every order, with `refPrice` for slippage),
`LiveEvent` (audit log). Migration `20261204000000_live_trading`.

## Known limitations

- Single-market strategies only; cross-market portfolios are not supported yet.
- Engine SL/TP are checked against the mark every cycle (~5 s), not tick by tick.
  The exchange stop is the protection when the server is down.
- Fees and funding are not reconciled into P&L yet; read them from the exchange.
- The ccxt adapter has been tested against `SimVenue` and the installed ccxt source,
  not yet against live testnet endpoints. Run a testnet session before mainnet.

## Files

`src/lib/live/` (planner, executor, store, shadow, service, secrets, config, venues/),
`src/server/jobs/live-worker.job.ts`, `src/app/api/live/**`, `src/app/api/strategies/[id]/live`,
`src/components/workspace/LivePanel.tsx`, tests in `src/__tests__/live-trading.test.ts`.
