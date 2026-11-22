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

Buying debits cash, shorting credits it, and gross exposure above equity shows
up as negative cash. The engine **reports** the leverage it ran at rather than
capping it; a strategy that levers 3× is visibly one that levers 3×.

### What is not modelled

- No margin calls or liquidations. A run whose equity reaches zero stops and
  says so, but a real account at 3× gross could be closed out well before that.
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
