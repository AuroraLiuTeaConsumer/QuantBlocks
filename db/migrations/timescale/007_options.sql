-- ─────────────────────────────────────────────────────────────────────────────
-- TimescaleDB Migration 007 — Binance European options (browse + record)
--
-- Run via:  npm run setup:timescale
-- Safe to re-run — all statements use IF NOT EXISTS.
--
-- Binance deletes every endpoint's data for an option once it expires, so
-- QuantBlocks keeps its own copy: contract terms, hourly mark-price candles and
-- hourly mark/IV/greeks snapshots, written by `npm run options:record`.
--
-- These are kept apart from `candles` on purpose: an option mark price is
-- Binance's model price, not a traded price, and must never be picked up as a
-- tradable market series by backtests, paper or live trading.
-- ─────────────────────────────────────────────────────────────────────────────

-- Contract terms. Rows stay after expiry so recorded history remains browsable.
CREATE TABLE IF NOT EXISTS option_contracts (
  symbol            TEXT             PRIMARY KEY,         -- 'BTC-261225-85000-C'
  underlying        TEXT             NOT NULL,            -- 'BTCUSDT'
  side              TEXT             NOT NULL,            -- 'CALL' | 'PUT'
  strike            DOUBLE PRECISION NOT NULL,
  expiry            TIMESTAMPTZ      NOT NULL,
  unit              DOUBLE PRECISION NOT NULL DEFAULT 1,  -- underlying units per contract
  status            TEXT             NOT NULL,            -- last Binance status seen
  first_seen        TIMESTAMPTZ      NOT NULL DEFAULT now(),
  last_seen         TIMESTAMPTZ      NOT NULL DEFAULT now(),
  -- Settlement, from /eapi/v1/exerciseHistory once the contract has expired.
  settlement_price  DOUBLE PRECISION,
  settlement_result TEXT
);
CREATE INDEX IF NOT EXISTS idx_option_contracts_chain
  ON option_contracts (underlying, expiry);

-- Hourly mark-price candles (Binance /eapi/v1/markKlines).
CREATE TABLE IF NOT EXISTS option_mark_candles (
  ts        TIMESTAMPTZ      NOT NULL,   -- candle open time
  symbol    TEXT             NOT NULL,
  timeframe TEXT             NOT NULL,   -- '1h'
  open      DOUBLE PRECISION NOT NULL,
  high      DOUBLE PRECISION NOT NULL,
  low       DOUBLE PRECISION NOT NULL,
  close     DOUBLE PRECISION NOT NULL,
  PRIMARY KEY (ts, symbol, timeframe)
);
SELECT create_hypertable('option_mark_candles', 'ts',
  chunk_time_interval => INTERVAL '30 days', if_not_exists => TRUE);
CREATE UNIQUE INDEX IF NOT EXISTS idx_option_mark_candles_series
  ON option_mark_candles (symbol, timeframe, ts DESC);

-- Hourly snapshots of mark, implied volatility and greeks (/eapi/v1/mark),
-- with the underlying index. Binance serves no history for these at all.
CREATE TABLE IF NOT EXISTS option_marks (
  ts          TIMESTAMPTZ      NOT NULL,  -- snapshot hour (UTC, floored)
  symbol      TEXT             NOT NULL,
  mark_price  DOUBLE PRECISION NOT NULL,
  mark_iv     DOUBLE PRECISION,
  bid_iv      DOUBLE PRECISION,
  ask_iv      DOUBLE PRECISION,
  delta       DOUBLE PRECISION,
  gamma       DOUBLE PRECISION,
  theta       DOUBLE PRECISION,
  vega        DOUBLE PRECISION,
  index_price DOUBLE PRECISION,
  PRIMARY KEY (ts, symbol)
);
SELECT create_hypertable('option_marks', 'ts',
  chunk_time_interval => INTERVAL '30 days', if_not_exists => TRUE);
CREATE UNIQUE INDEX IF NOT EXISTS idx_option_marks_series
  ON option_marks (symbol, ts DESC);

-- One row per recorder pass, so the UI can say how current the record is.
CREATE TABLE IF NOT EXISTS option_record_runs (
  started_at  TIMESTAMPTZ NOT NULL PRIMARY KEY,
  finished_at TIMESTAMPTZ,
  contracts   INTEGER,
  candles     INTEGER,
  marks       INTEGER,
  error       TEXT
);
