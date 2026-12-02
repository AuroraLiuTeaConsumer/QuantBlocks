-- Operational state is separate from immutable historical candles.
CREATE TABLE IF NOT EXISTS live_quotes (
  exchange text NOT NULL, symbol text NOT NULL, payload jsonb NOT NULL,
  observed_at timestamptz NOT NULL, PRIMARY KEY(exchange, symbol)
);
CREATE TABLE IF NOT EXISTS live_feeds (
  exchange text PRIMARY KEY, heartbeat timestamptz NOT NULL,
  connected boolean NOT NULL, error text
);
CREATE TABLE IF NOT EXISTS live_series (
  exchange text NOT NULL, symbol text NOT NULL, timeframe text NOT NULL,
  -- Next open-time to audit. Never advanced by a WebSocket insert.
  repair_cursor timestamptz, error text,
  PRIMARY KEY(exchange, symbol, timeframe)
);
ALTER TABLE live_series ADD COLUMN IF NOT EXISTS latest_closed_at timestamptz;
CREATE TABLE IF NOT EXISTS live_markets (
  exchange text NOT NULL, symbol text NOT NULL, coin text NOT NULL,
  instrument text, active boolean NOT NULL DEFAULT true,
  PRIMARY KEY(exchange,symbol)
);
ALTER TABLE live_markets ADD COLUMN IF NOT EXISTS equity boolean NOT NULL DEFAULT false;
