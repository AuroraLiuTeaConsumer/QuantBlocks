# QuantBlocks UI Redesign — Deferred (Backend-Dependent) Features

This file tracks design features from the redesign prototype that are **not** implemented
in the UI pass because they require new API endpoints, data models, or backend work that
does not yet exist. UI for these is shipped with clearly-labeled skeleton / mock placeholders
(see `src/lib/mock/*` — every mock is marked `// PLACEHOLDER`). Replace the placeholders
as each backend capability lands, then delete the corresponding mock.

---

## Portfolio Home (`/`)

- [ ] **Portfolio aggregate API** — `GET /api/portfolio/summary`. Returns, across all
      strategies: total equity, total capital allocated, net P&L (abs), return-on-capital %,
      total-equity, max drawdown %, average win rate, open-position count, best performer.
      UI currently renders these from `src/lib/mock/portfolio.ts`.
- [ ] **Account-value / PnL time series** — `GET /api/portfolio/equity?window=24H|7D|30D|All`.
      Feeds the area chart (Account Value vs PnL tabs). Currently a deterministic mock series.
- [ ] **Launched-vs-Testing strategy status derivation** — a strategy is "Launched" when it
      has an active live paper/worker session (see paper-session model), "Testing" when its
      most recent activity is a backtest or a non-live paper run. Requires a strategies list
      endpoint enriched with session state + latest run metrics. Until then the Portfolio
      tables and the Strategies-list tabs use mock rows and cannot classify real strategies.
- [ ] **Per-strategy performance fields** — allocated capital, live P&L, ROI, win rate,
      max DD, Sharpe, est. return, trade count, source (paper|backtest), "updated" label,
      sparkline series. Currently mock. These come from the aggregate/strategies endpoint above.
- [ ] **Per-strategy sparklines** — 24-point equity/return series per strategy for the
      table + card sparklines. Needs a lightweight historical-equity endpoint.

## Markets Page (`/markets`)

- [ ] **Live market ticker API** — `GET /api/markets`. Per instrument: last price, 24h change %,
      24h volume, funding rate, 7-day trend series. Should be driven off the existing
      ingest / TimescaleDB layer + a live price source. UI currently reads `src/lib/mock/markets.ts`.
- [ ] **Create strategy pre-loaded with a chosen symbol** — the Markets "+ Strategy" action and
      the workspace instrument chip both assume per-strategy instrument selection. **Blocker:**
      `POST /api/strategies` currently hard-codes `instrument: "BTC-PERP"` and ignores any
      `instrument` field in the body. Add `instrument` to the create payload (validated against
      `INSTRUMENT_MAP` in `src/lib/market-data/types.ts`) so a market row can spin up a strategy
      on its symbol. Until then "+ Strategy" creates a BTC-PERP strategy regardless of the row.

## Workspace (`/strategies/[id]`)

- [ ] **Always-visible price chart + OHLC price bar** — the prototype hoists a single candlestick
      chart above the terminal that is visible regardless of the Backtest/Paper tab, plus a price
      strip (O/H/L/C, 24h change, funding). This needs (a) a standalone bars fetch on workspace
      load independent of any run, and (b) a live price/funding ticker for the strip. The current
      UI keeps each chart inside its Backtest/Paper panel (already wired to live run data). Hoisting
      is a data-wiring refactor + live ticker, not pure UI — deferred.
- [ ] **Strategy Logic read-only preview accuracy** — the collapsible right-rail preview renders the
      real graph via the existing canvas in a non-interactive scaled container. The node/edge/valid
      counts shown in its header must come from the live graph + validator
      (`src/lib/strategy/validator.ts`); wire these once the preview is populated from `displayGraph`.

## Global Nav

- [ ] **New Strategy from nav with instrument choice** — nav "New Strategy" routes to
      `/strategies?create=1`. Selecting an instrument at creation is blocked by the same
      hard-coded `instrument` in `POST /api/strategies` (see Markets item).
- [ ] **Avatar / account menu** — nav shows a static "QB" avatar tile. No auth/account system
      exists yet; wire to a real user/session when auth lands.

## Internationalization (i18n)

- [ ] **Locale infrastructure** — set up `next-intl` (preferred for App Router) or
      `react-i18next` with `en` / `fr` / `zh` message catalogs. The prototype uses an inline
      string-as-key map (EN→FR/ZH) — port those strings into locale files.
- [ ] **Wire the language switch** — the nav EN | FR | 中 switch currently only persists the
      chosen locale to `localStorage` (`qb_lang`) and does not translate. Connect it to the
      i18n provider + `<html lang>` once locale files exist.
- [ ] **Translate all surfaces** — Portfolio, Strategies, Markets, Workspace, and the graph
      editor. Prototype `I18N` map (in the prototype HTML) is the source list of keys.
