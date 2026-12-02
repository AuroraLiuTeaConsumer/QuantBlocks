# Live market data

Run the web app normally, and run the independent collector continuously:

```sh
docker compose --profile live up -d --build market-data
docker compose logs -f market-data
```

For a host process using `.env.local` / `.env`: `npm run market:live`.
The old `ws-ingest` entry point now starts this same automatic collector; per-symbol CLI flags are no longer used. Do not run both. A PostgreSQL advisory lock enforces one collector per database.

## Coverage

Every ten minutes the collector intersects symbols already stored in `candles` (plus the built-in instrument selector) with active Binance USDT perpetuals and Hyperliquid perpetuals. Delisted markets are not subscribed. It collects `1m, 3m, 5m, 15m, 30m, 1h, 4h, 1d` closed candles. Optional `LIVE_BINANCE_COINS` and `LIVE_HYPERLIQUID_COINS` comma-separated lists add seed symbols; they do not exclude existing stored markets. Restart after changing these variables. Docker users must pass them through the service environment.

Binance subscriptions are sharded across sockets, with paced subscription messages. Hyperliquid normally subscribes to all eight periods and asset contexts; if the stored universe exceeds the 1000-subscription budget, it subscribes to one-minute candles and contexts and reconciles other periods through REST. Recovery is bounded to one sequential REST lane per exchange with a minimum 350 ms pause; initial bulk catch-up can take considerable time. Historical and live writes coexist.

Latest quotes are persisted from WebSocket events and a 15-second REST fallback. The frontend reads the local `/api/market-data/live` snapshot every five seconds, avoiding per-browser requests to exchanges. Binance prices are last trades; Hyperliquid prices are mids, or marks when mids are unavailable. Volume is quote notional. Funding rates are displayed with the exchange settlement interval, not compared as equal-duration rates. This service does not import historical funding settlements, order books, or trades.

## Recovery and failure behavior

- Closed candles are inserted idempotently before Redis notification. Unclosed or invalid candles are rejected.
- A durable per-market/per-period repair cursor advances only across a verified continuous prefix in PostgreSQL. Live inserts never move it. Failed requests or writes leave it retryable.
- Reconnects use exponential backoff with jitter; a silent connection is replaced. Periodic REST audits recover missed messages and process downtime.
- Newly tracked periods initially bootstrap up to 500 bars. Existing periods resume after their latest stored bar (existing gaps before that initial boundary are not exhaustively scanned).
- Hyperliquid exposes only the most recent 5000 candles. Older gaps remain explicitly flagged and require an external historical source; the cursor never silently jumps them.
- During large historical recovery, the latest quotes and WebSocket candles continue updating. A recovery cursor behind the latest bar does not necessarily mean the quote is old.
- Frontend errors and quotes older than 30 seconds are displayed as stale. Missing history produces no synthetic sparkline. The Markets page exposes per-series recovery errors and latest timestamps.
- PostgreSQL protects against duplicate collector instances. Docker restarts a failed process; health checks detect missing collector heartbeats. Provider failures are shown separately from process health.
- The paper worker drains stored bars in order instead of jumping across a missing bar on a WebSocket notification. Keep the paper worker running separately if worker-mode simulation is required.

## Verification

```sh
npx vitest run src/__tests__/live-market-data.test.ts
node --import tsx scripts/verify-live-market-data.ts
```

The integration script creates and drops a uniquely named isolated schema on the configured PostgreSQL database. It tests eight concurrent writers, idempotency, a missing middle bar, provider failure, database insert failure, checkpoint preservation and retry, and rejection of older quotes. It does not remove or replace production candles.

## Binance US equity perpetuals

The same market-data service also discovers every trading USDT contract Binance classifies as EQUITY and TRADIFI_PERPETUAL, including ETF contracts. It subscribes and repairs all eight timeframes through the Binance Futures public API. Markets → Binance · US equity perps shows contract prices, rolling 24h changes, volume and funding. No brokerage credentials are required.
