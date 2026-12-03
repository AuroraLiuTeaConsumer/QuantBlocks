# Cross-Market Backtesting

Backtesting a strategy that trades a **universe** rather than one instrument:
ranking every perp in the cross-section, holding many of them at once, long and
short, and rebalancing on a schedule.

The single-instrument engine (`lib/backtest/backtest.ts`) cannot express this —
it runs one candle series through a graph and holds at most one position. This
is a second engine that reuses the first one's execution assumptions and its
metrics, so numbers from the two are comparable.

---

## Pieces

| Module | Role |
|--------|------|
| `lib/market-data/universe.ts` | What instruments exist: discovery from the exchange, and what is stored in TimescaleDB |
| `lib/market-data/providers/binance-archive.ts` | Historical symbol list, including delisted perps |
| `lib/backtest/panel.ts` | Aligned multi-symbol panel: one shared timeline, holes kept as holes |
| `lib/backtest/cross-market.ts` | Portfolio simulator: target weights → fills, fees, funding, equity |
| `lib/backtest/cross-market-runner.ts` | Orchestration: universe → panel → funding → strategy → result |
| `lib/backtest/cross-market-log.ts` | Trims a run for storage in `BacktestRun.log` |
| `lib/strategy/cross-market/beta.ts` | Rolling beta estimation (Frazzini-Pedersen form) |
| `lib/strategy/cross-market/betting-against-beta.ts` | The BAB strategy |
| `lib/strategy/cross-market/registry.ts` | Strategy keys, param schemas, factories |
| `lib/strategy/cross-market/config.ts` | Validation for the stored `crossMarketKind` / `params` / `universe` |

UI: `/cross-market`. API: the usual `POST /api/strategies/:id/backtests`, which
branches on `language = "cross_market"`.

---

## Execution model

Identical in spirit to the single-instrument engine:

1. **Decide on a close, fill at the next open.** A rank computed from closing
   prices cannot be traded at those closing prices.
2. **Slippage moves every fill against the trade**; fees are charged on absolute
   notional, both directions.
3. **Funding is charged per open position per bar.** Longs pay a positive rate.
4. **Metrics come from `computeMetrics`** — the same function, so Sharpe here
   means what Sharpe means there.

Accounting is cash plus mark-to-market:

```
equity = cash + Σ qtyᵢ · closeᵢ        (qty signed)
```

Opening and rebalancing reserve gross marked notional divided by the strategy leverage, plus execution costs. The default is 1×. Explicit strategy settings allow 1–20×. Weights specify target exposure, and the account leverage limits the combined long and short legs.

The backtest and paper replay share a cross-margin account. Maintenance margin is 0.5% of gross marked exposure. On a gap the engine liquidates at the quoted open. Intrabar it models a simultaneous move from each open toward the long low or short high, evaluates protective stops in price order, and closes at the maintenance threshold with configured slippage and fees. A missing quote delays that leg's liquidation until it trades again. Liquidation halts new entries.

### What is not modelled

- No market impact beyond flat slippage, and no cap on position size relative to
  an instrument's own turnover.
- No borrow cost or margin interest beyond perp funding.
- No out-of-sample split yet (the single-instrument splitter cannot re-prime a
  panel's warmup per segment). Runs record this in `log.splitUnavailable`.

---

## The panel

A panel is one regular timeline plus, per symbol, either a bar or `null`.

Two rules matter more than the rest:

- **Alignment is by timestamp, never by array position.** Zipping per-symbol
  arrays by index would line up bar 500 of a 2021 listing with bar 500 of a 2024
  listing — different dates — and every cross-sectional comparison after that is
  meaningless.
- **Holes stay holes.** A missing bar is never forward-filled. A forward-filled
  halt is a fabricated zero-return, zero-volatility observation, which a beta
  sort reads as a wonderfully low-beta asset and buys.

An instrument listed mid-panel has leading nulls and a `firstBarIndex`; that is
data, not a defect.

---

## Survivorship bias

`loadStoredUniverse()` reads the database, not the exchange's current listings,
on purpose: a coin delisted in 2024 was perfectly tradable in 2022, and dropping
it makes every historical backtest a study of coins that happened to survive.

For that to help, the delisted instruments have to be **ingested** in the first
place. `exchangeInfo` only returns what is listed today, so:

```bash
# Includes perps the exchange has delisted (ccxt's inactive markets plus the
# public data archive's historical symbol list)
npx tsx scripts/ingest-universe.ts --timeframe 1d --days 2500 --includeDelisted
```

Binance still serves klines for delisted symbols once the name is known, and
`CCXTProvider.fetchCandles` falls through to the raw endpoint for symbols absent
from `loadMarkets`.

A universe backfilled **without** `--includeDelisted` is survivors-only. Check
before trusting a result: a cross-sectional short leg especially is flattered or
penalised by which failures are missing.

---

## Asset classes

Binance now lists tokenized equity and commodity perps (NVDA, SOXL, XAU, QQQ)
alongside crypto, on the same venue with the same API shape. `MarketInfo.assetClass`
reads the exchange's own classification, and discovery keeps `['crypto', 'unknown']`
by default. Mixing TradFi perps into a crypto beta sort silently turns it into a
cross-asset bet on equity beta.

```bash
npx tsx scripts/discover-universe.ts --assetClasses equity,commodity   # see them
```

---

## Betting Against Beta

Frazzini & Pedersen (2014). The claim: leverage-constrained investors bid up
high-beta assets, so the security market line is too flat. A portfolio long
low-beta assets levered to beta 1 and short high-beta assets delevered to beta 1
should then earn a positive return with no market exposure.

**Beta** is estimated as `ρ · (σᵢ / σₘ)` rather than by regression, because the
pieces want different windows: volatility from a shorter window of single-period
returns, correlation from a longer one of *overlapping* 3-period returns so that
instruments which do not trade in lockstep are not assigned an artificially low
correlation. It is then shrunk toward 1 with weight 0.6 — the sort takes the
extremes of the beta distribution, which is exactly where estimation error
concentrates, and the leverage applied is 1/β, so an understated beta is rewarded
with a bigger position.

**Weights** are rank-based: with `z` the beta rank and `z̄` its mean,
`k = 2/Σ|z − z̄|`, the long leg is `k·(z̄ − z)⁺` and the short leg `k·(z − z̄)⁺`.
Each leg sums to 1. Then the long leg is scaled by `1/β_L` and the short by
`1/β_H`, leaving ex-ante portfolio beta zero.

**Deviations from the paper**, all deliberate and all parameters:

| Setting | Paper | Here | Why |
|---------|-------|------|-----|
| Correlation window | 5 years | 1 year | Most crypto perps have not existed for five years; demanding it is itself a survivorship filter |
| Market proxy | Market index | Equal-weight universe | A turnover-weighted crypto index is BTC and ETH; "beta" would mean "beta to BTC" |
| Liquidity filter | — | Median $ volume floor | Crypto's long tail trades a few thousand dollars a day |
| Gross leverage | Uncapped | `maxGrossLeverage` (4 default) | Both legs scale together, so beta neutrality survives the cap |
| Per-asset weight | Uncapped | `maxWeightPerAsset` (0.15) | A thin cross-section would otherwise concentrate; reported via `weightCapped` because clamping is asymmetric and does move portfolio beta |

Nothing else is overlaid: no volatility targeting, no stop-losses, no sector
neutrality, no funding or momentum tilt, no window optimisation.

---

## Running one

From the UI: `/cross-market` → configure → **Run backtest**. The run is saved
against a real `Strategy` row (`language = "cross_market"`), so its parameters
are recoverable and it appears in the strategies list.

From the terminal:

```bash
npx tsx scripts/run-cross-market.ts --from 2021-01-01 --to 2026-11-01
npx tsx scripts/run-cross-market.ts --rebalanceEvery 5 --maxGrossLeverage 3
npx tsx scripts/run-cross-market.ts --noFunding --feeBps 0 --slippageBps 0 --verbose
```

Both paths go through `runCrossMarket()`, so a run reproduced in the terminal is
the run the app recorded.

---

## Adding a strategy

1. Write a `CrossMarketStrategy`: `warmupBars` plus `decide(ctx)` returning
   target weights (signed fractions of equity) or `null` to hold.
2. Add a zod param schema and a factory to `registry.ts`.
3. It is then selectable in the UI, storable on a `Strategy` row, and runnable
   from the CLI — no other wiring.

```ts
const strategy: CrossMarketStrategy = {
  name: "equal-weight-momentum",
  warmupBars: 90,
  decide(ctx) {
    if (ctx.index % 20 !== 0) return null;      // monthly
    const ranked = ctx.tradable /* … score … */;
    return { weights: /* … */, diagnostics: { /* shown in the UI */ } };
  },
};
```

`diagnostics` is free-form and is surfaced per rebalance in the run log and the
UI — it is where a strategy explains what it just did.

## Unified strategy workspace and paper trading (December 2026)

Create every strategy from **Strategies → New Strategy**. Choose **Single market**
for graph/Python strategies, or **Multiple markets** for a portfolio. Multiple
markets can be an explicit searchable selection or all stored markets on one
exchange. A portfolio requires at least two distinct symbols. New portfolios
start with the equal-weight long template; Betting Against Beta remains available
in strategy settings and needs a sufficiently broad eligible universe (20 by
default). Selecting several symbols does not replicate a graph across them.

All strategies open at `/strategies/[id]` with the same header and **Backtest /
Paper Trading** tabs. The legacy `/cross-market` URL redirects to `/strategies`.
Each portfolio opens its own saved parameters, market selection and latest
completed backtest; there is no shared “saved run” selector that can overwrite a
different strategy. Portfolio results retain attribution, costs, equity and
rebalance detail. A session locks market/strategy settings until stopped.

### Multi-market paper sessions

The existing paper start/session/poll/stop/reset endpoints now dispatch portfolio
strategies to `lib/paper/cross-market.ts`. No database migration is needed:
`PaperSession.engineState` holds a versioned `cross-market-paper-v1` checkpoint.
The checkpoint includes the frozen strategy/universe, capital and costs, signed
positions, lots, pending next-bar orders, marks, equity history, trade episodes,
funding/fees and the strategy's rebalance cursor. `mode = cross-market-poll`
keeps these sessions out of the single-instrument worker.

`runCrossMarketBacktest` remains the accounting implementation for both modes.
Paper batches use `finalize: false` and restore its checkpoint; stopping invokes
the same closing/fee path at the last processed bar. BAB restores its rebalance
state as well as its accounting state. Decisions at a batch's last close remain
pending until the next batch's first open. A missing candle does not imply a
confirmed delisting: paper mode retains the position at its last mark instead of
liquidating it. Backtest delisting behavior is unchanged.

The client advances at most five closed slots every two seconds while the
workspace is visible. It waits at the stored-data edge and continues when
candles arrive. Refresh restores the session; closing/hiding the workspace pauses
polling, not the saved state. This is historical paper replay with catch-up, not
exchange order execution or an autonomous background portfolio worker. Warmup
history must already exist; no automatic universe-wide ingestion is triggered.
The symbol list is frozen when starting, including for an “all stored” selection.

Updates use optimistic compare-and-swap on status, cursor and update timestamp.
Overlapping polls re-read the state before retrying. Stop/reset races cannot
resurrect a stopped/reset session. Double-starts are serialized on the Strategy
row. Database failures leave the old checkpoint intact. Funding query errors are
surfaced and retried rather than silently removing carry; absent stored funding
events still contribute zero. Paper trades are retained with symbol-qualified
reasons in the checkpoint and exposed via the existing trades endpoint, rather
than misusing the single-instrument `PaperTrade` rows.

Limitations: this implementation reloads the aligned history and stores cumulative
checkpoint history, so long sessions over large universes are more expensive than
a dedicated streaming worker. Cross-market out-of-sample splitting is unavailable. Data gaps require ingestion; an entirely missing
next slot waits rather than inventing bars.

### Verification

- Unit tests compare serialized multi-batch replay with one-shot backtests,
  including costs, funding, next-open fills, stop liquidation, missing candles
  and BAB rebalance timing.
- `npm run test:cross-paper-db` uses an isolated temporary app schema and reads
  existing Binance BTC/ETH daily history. It checks concurrent starts/polls,
  settings locks, injected PostgreSQL update failure, stop and reset races.
  It requires daily candles covering warmup before October 2026, and drops only
  its own `cross_paper_verify_*` schema on completion.

### Natural-language portfolio rules

The multi-market workspace now includes AI Strategy Builder. `/api/ai/builder/message`
accepts `mode: "cross_market"` and returns a validated complete `portfolioDraft`.
Users can discuss revisions, inspect/edit the JSON preview, apply it, and save.
The existing selected universe/timeframe remain authoritative. Chat is session-local;
applied rules persist in `Strategy.params` with kind `custom-portfolio`.

Custom portfolios rank and filter markets by momentum, close/SMA deviation,
rolling log-return volatility or mean dollar volume. They support long/short
basket counts, equal or inverse-volatility sizing, gross exposure and per-asset
caps, and rebalance cadence in bars. Insufficient eligible assets means cash;
unused capped allocation stays cash. Both legs share gross budget equally when
present. Missing factor history excludes that market; signals execute next open.
Backtests and paper sessions use the same implementation and checkpointed cadence.
Paper startup loads the maximum required factor warmup and universe history.

Unsupported requests (e.g. arbitrary pair spreads, cross-asset triggers, intrabar
stops or funding factors) prompt clarification instead of pretending to implement
them. AI output is never executed as code. Existing single-market builder behavior
is unchanged. `custom-portfolio.test.ts` covers ranking, filtering, no future data,
missing candles, strict validation and serialized execution parity.

### Python portfolios and custom indicators

Choose **Python portfolio** in Strategy settings to edit `decide(history)`.
`history` maps each selected CCXT symbol to its aligned closed OHLCV history;
missing slots are `None`. Return signed equity weights, `{}` to close the book,
or `None` to keep it. The configured warmup and rebalance interval are measured
in bars; weights are validated against gross and per-market caps (exceeding a
cap fails visibly instead of silently rescaling). Decisions fill next open in
the shared accounting engine. Python paper sessions replay from their fixed
history origin; use deterministic code and no external mutable state.
Execution has a 30-second timeout and a 1,000,000 market-bar input limit.

The **Market & indicators** chart switches between the selected universe's
markets. It shows the latest 500 closed slots of stored candles, selectable
built-in overlays/panes and attached Python indicators. It is a research chart,
independent of the backtest date window or paper replay cursor; refresh it to
load newly ingested candles. No synthetic candles are used for cross-market charts.

Use **Custom indicators** to create or revise Python manually or with AI,
preview, and save to the reusable library. `update(bar, state, params)` returns
`(outputs, next_state)`; state initially is `{}`, each declared output is a finite
number or `None` during warmup. A missing bar resets indicator state. Strategies
embed attached definition snapshots; updating the library does not alter them.
Reattach to update a strategy. Running paper sessions block indicator/code edits.

Single- and multi-market Python strategies can call
`indicator("indicator_id", bars, optional_parameter_overrides)` to get one output
dictionary per input bar. Custom indicators also appear in single-market chart
responses and the dedicated indicator chart. Custom indicators also work as visual graph nodes with editable parameters and
named output ports. Nodes embed a definition snapshot and can explicitly update
from the library. AI Strategy Builder receives the available custom indicator
metadata and generates nodes with the same snapshots and validated output ports.

All Python execution retains the existing local-only gate:
`QUANTBLOCKS_ENABLE_PYTHON=1` and non-production mode. AI generation never executes
source; preview and execution require the gate. The new additive Prisma migration
creates `CustomIndicator` and `Strategy.customIndicators`; run
`npx prisma migrate deploy` and regenerate/restart the client on other installs.
