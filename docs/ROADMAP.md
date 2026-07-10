# QuantBlocks — Product Roadmap

> Last updated: 2026-07-10. Based on architecture review after MVP completion.

## Current State

MVP is fully delivered. The platform supports AI-assisted strategy building, multi-timeframe backtesting with real TimescaleDB candles, paper trading with historical replay, 19 built-in indicators, multi-symbol market data ingestion, and a live chart interval selector.

**What is already further along than it looks:**
- **Indicator system** — 19 indicators (SMA, EMA, RSI, MACD, Bollinger, ATR, VWAP, Stochastic, OBV, ADX, Donchian, Keltner, Supertrend, WMA, CCI, ROC, Momentum, PrevHL, ElderRay) are in `src/lib/indicators/registry.ts`, computed every bar by the engine. Indicator subplot panes are almost entirely a frontend job.
- **Multi-market substrate** — `INSTRUMENT_MAP` already maps BTC/ETH/SOL/BNB/XRP/DOGE across Binance/Bybit/OKX/Hyperliquid. Provider code exists. Only ingestion is missing for non-BTC symbols.
- **Engine is pure and untouchable** — `src/lib/strategy/engine/runtime.ts` is synchronous and covered by 25 tests. All new capabilities (including ML) enter through the indicator registry (`case "indicator"` in runtime), not by editing the engine.

---

## Recommended Phase Order

```
Phase 1 → Phase 2 → Phase 3 → Phase 4 → Phase 5
 Chart     Markets     ML      Wallet    Live
 Panes    Expansion   Blocks   Auth     Trading
```

Rationale: highest value / lowest risk first. Each phase either stands alone or unlocks the next one.

---

## Phase 1 — Indicator Subplot Panes

**Value:** High. Immediately visible upgrade for every user. The engine already computes every indicator every bar.

**Complexity:** Low. No new dependencies, no engine changes, no migrations.

**Estimated effort:** 1–2 days.

### What to build

**New API route** — `GET /api/strategies/[id]/indicators`
- Compiles the strategy graph, steps over the bar window, collects `state.nodeValues[nodeId]` and multi-output `${nodeId}:${outputName}` slots per bar.
- Returns: `{ nodeId, indicatorId, panel: "overlay" | "separate", outputs: [{ name, points: [{time, value}] }] }`
- Use `IndicatorDefinition.display` metadata (already in `src/lib/indicators/types.ts`) to determine overlay-on-price (SMA/EMA/Bollinger) vs. separate pane (RSI/MACD/ATR).

**Refactor `TwoPaneChart` → `MultiPaneChart`**
- Today: hardcoded two panes (price + equity) with bilateral crosshair/range sync.
- Target: N-pane registry with the same sync logic generalized to a list of charts.
- Panes: price (with overlays), equity, then optional indicator panes (RSI, MACD, volume, etc.).
- Pane config stored client-side per strategy (`localStorage` first, DB column later).
- **Critical:** preserve the streaming `appendBar`/`appendEquity` imperative handle contract used by `PaperTradingPanel` — regression-test paper streaming after refactor.

### Risks
- Chart performance with many synced panes — cap pane count (recommend max 4 extra panes).
- `TwoPaneChart` is used by both `BacktestPanel` and `PaperTradingPanel` including the streaming path; changes must preserve the `ref` contract.

---

## Phase 2 — More Markets

**Value:** Medium–High. Unlocks cross-sectional ML features and live-trading parity (you can only trade what you can backtest).

**Complexity:** Low. The plumbing is written; only ingestion is missing.

**Estimated effort:** 1 day.

### What to build

- Parameterize `src/server/jobs/ingest-candles.job.ts` to loop over multiple symbols. Start with ETH and SOL.
- Generalize `ws-ingest.job.ts` to subscribe to multi-symbol WebSocket kline streams simultaneously. The consumer side (Redis channel per `{exchange}:{symbol}:{tf}`) is already ready.
- Fill any timeframe gaps in `src/app/api/strategies/[id]/bars/route.ts` (e.g. 3m, 30m resolutions).
- Surface newly-ingested symbols in the strategy creation UI (instrument picker).

### Risks
- Storage growth — decide which symbols are always-ingested vs. lazily-ingested-on-first-use.
- Exchange rate limits during multi-symbol backfill — the `RateLimiter` handles this, but expect longer initial ingestion time.

---

## Phase 3 — ML Strategy Blocks

**Value:** High. The genuine differentiator. No other visual strategy builder offers drag-in ML blocks.

**Complexity:** High. The engine constraint (pure, synchronous) requires a careful design.

**Estimated effort:** 1–2 weeks.

### Core constraint

`runtime.ts` is synchronous and off-limits. ONNX/tensor inference is async. The solution is to split training (offline) from inference (in-step), and for async models use precompute-and-seed.

### Architecture

**New module: `src/lib/ml/`**

```
src/lib/ml/
  features.ts        — shared feature extraction (train + serve; MUST be one code path to prevent lookahead leakage)
  registry.ts        — loads artifacts, creates IndicatorDefinitions
  pca.ts             — PCA in-step indicator (pure JS, synchronous)
  random-forest.ts   — RF in-step indicator (pure JS tree traversal, synchronous)
  cnn.ts             — CNN precompute helper (onnxruntime-node, async) + thin in-step reader
```

**Delivery vehicle: indicator registry, not new node types**
- ML models register as `IndicatorDefinition`s via `src/lib/indicators/registry.ts`.
- They enter the engine through the existing `case "indicator"` path.
- This requires zero engine changes.

**Training (always offline)**
- `src/server/jobs/train-model.job.ts` — pulls candles from TimescaleDB, builds a feature matrix via `features.ts`, trains, and writes an artifact.
- PCA: compute in JS (or Python-offline); store components as JSON — no runtime dep.
- Random Forest: train offline (Python/sklearn); export tree structure to JSON. RF inference = pure tree traversal in JS, fully synchronous.
- CNN: train offline (Keras/PyTorch); export to ONNX.

**Inference — resolving the async tension**
- PCA + RF: synchronous → run directly inside registry `step()`. No special handling needed.
- CNN: precompute per-bar signals outside `step()` (batch for backtest, per-new-bar in the paper poll caller), using `onnxruntime-node`. Seed the result into `engineState.indicators.generic[mlNodeId]` before calling `step()`. The CNN's `step()` just reads that pre-seeded value. Engine stays pure, synchronous, unmodified.

**New Prisma table: `MlModel`**
```sql
-- Raw SQL migration (never prisma migrate dev)
CREATE TABLE ml_models (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        TEXT NOT NULL,           -- 'pca' | 'rf' | 'cnn'
  symbol      TEXT NOT NULL,
  timeframe   TEXT NOT NULL,
  feature_spec JSONB NOT NULL,
  artifact_path TEXT NOT NULL,
  metrics     JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

### Ship order within Phase 3
1. PCA + Random Forest first — pure JS, zero new native deps.
2. CNN as fast-follow — adds `onnxruntime-node` native dep.

### Risks
- **Lookahead leakage** — feature extraction must be strictly causal (no future bars). `features.ts` must be shared between train and serve. Walk-forward validation, not a single train/test split.
- **Decide inference model before coding** — precompute-and-seed (recommended) vs. Python inference sidecar (simpler to train but adds a service and network hop). This choice dictates the whole module shape.
- **`onnxruntime-node`** is a heavier native dep. Defer CNN if you want to defer it.

---

## Phase 4 — Wallet Connect / Auth

**Value:** Medium (standalone user-scoping), High (hard prerequisite for live trading).

**Complexity:** Medium. Retrofit `userId` onto all core tables; breadth of ownership guards.

**Estimated effort:** 3–5 days.

### What to build

**Auth flow: SIWE (Sign-In With Ethereum, EIP-4361)**
- Frontend: `wagmi` + `viem` (MetaMask + WalletConnect support).
- Backend: `POST /api/auth/nonce` (generate nonce), `POST /api/auth/verify` (verify signed message via `viem.verifyMessage`, issue httpOnly session cookie).
- Recommendation: custom minimal flow (~100 lines) over `next-auth` to avoid App Router friction.

**Schema migration (raw SQL — never `prisma migrate dev`)**
```sql
CREATE TABLE users (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  address    TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE "Strategy"     ADD COLUMN user_id UUID REFERENCES users(id);
ALTER TABLE "BacktestRun"  ADD COLUMN user_id UUID REFERENCES users(id);
ALTER TABLE "PaperSession" ADD COLUMN user_id UUID REFERENCES users(id);
-- Backfill existing rows to a single "legacy" user before adding NOT NULL constraint
```
Follow with `prisma db execute`, `prisma migrate resolve --applied`, `prisma generate`.

**Ownership guards**
- Every `/api/strategies`, `/api/paper`, `/api/backtests` route gains an ownership check against the session cookie.
- This is the bulk of the work — breadth, not depth.

### Risks
- The migration touches every core table — backfill existing ownerless rows to a legacy user before adding constraints.
- Every route needs a guard — easy to miss one. Audit all API routes after adding auth.
- Session security: use httpOnly cookie, short expiry, CSRF protection for state-mutating routes.

---

## Phase 5 — Live Exchange Trading

**Value:** Very High (the endgame feature). **Risk: Very High.**

**Complexity:** Very High. Real money, key custody, async fills, slippage, rate limits, and regulatory exposure.

**Estimated effort:** 2–4 weeks, minimum.

> **Start on Hyperliquid testnet, own wallet only, with a kill-switch. Do not route other users' capital without legal review.**

### What to build

**`ExchangeConnector` interface** (`src/lib/exchange/`)
```ts
interface ExchangeConnector {
  placeOrder(params: OrderParams): Promise<OrderResult>;
  cancelOrder(orderId: string): Promise<void>;
  getPositions(): Promise<Position[]>;
  getBalances(): Promise<Balance[]>;
  subscribeFills(onFill: (fill: Fill) => void): () => void;
}
```

**Implementations**
- `hyperliquid.connector.ts` — EIP-712 signed actions via `/exchange` endpoint using an **agent/API wallet** approved by the master wallet. App never holds the master key. Non-custodial model.
- `binance.connector.ts` / `coinbase.connector.ts` — API key + secret stored **encrypted at rest**. Custodial model (different trust surface).

> **Decide:** Hyperliquid-only (non-custodial) vs. multi-exchange (two different trust models) before writing the connector abstraction.

**`LiveSession`** table + advancement path
- Analogous to `PaperSession`/`advance.ts`.
- Signal generation: reuse the strategy engine (same as paper).
- `applyActions`: OPEN/CLOSE side effects become real order placement via `ExchangeConnector`.
- Equity and position sourced from **exchange fills**, not simulation. Reconciliation (async fills, partial fills, slippage) is the hard divergence from paper.

### Risks
- **Legal**: If other users' capital ever flows through the platform, you are likely in regulated-activity/KYC territory depending on jurisdiction. Even self-directed, key custody is a serious liability.
- **Fill reconciliation**: Async fills, partial fills, and slippage make live execution fundamentally different from paper. Plan for the reconciliation layer before writing order placement.
- **Start small**: Testnet → own wallet → one tiny live order behind a kill-switch → then expand.

---

## Shared Infrastructure

These modules are built once and consumed by multiple phases.

| Module | Built in | Used by |
|---|---|---|
| Indicator series API (`GET /api/strategies/[id]/indicators`) | Phase 1 | Subplot panes, ML feature inspection, live charts |
| Multi-symbol ingestion | Phase 2 | ML cross-sectional features, live trading parity |
| `User` / multi-tenancy layer | Phase 4 | Live trading, all future per-user features |
| ML model registry + artifact store (`MlModel` table) | Phase 3 | All three ML block types |
| `ExchangeConnector` interface | Phase 5 | Live trading + future portfolio/balance views |

---

## Decisions to Make Before Coding Each Phase

| Phase | Decision | Impact |
|---|---|---|
| Phase 1 | Cap on number of indicator panes? | Chart performance, UX |
| Phase 3 | Precompute-and-seed vs. Python sidecar for CNN? | Dictates entire ML module shape |
| Phase 3 | PCA+RF now, CNN later? | Avoids `onnxruntime-node` native dep initially |
| Phase 4 | Custom SIWE flow vs. next-auth? | Dev velocity vs. maintainability |
| Phase 5 | Hyperliquid-only vs. multi-exchange? | Connector abstraction scope |
| Phase 5 | Own-wallet-only vs. multi-user live trading? | Regulatory exposure |
