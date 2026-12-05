/**
 * QuantBlocks' own record of Binance options (TimescaleDB, migration 007).
 * Binance deletes an option's data at expiry; this is what remains.
 */
import type { Pool } from "pg";
import { getTimescalePool } from "./storage/timescale.client";
import type { MarkCandle, OptionContract, OptionMark } from "./binance-options";

const db = (pool?: Pool) => pool ?? getTimescalePool();

export async function upsertContracts(contracts: OptionContract[], seenAt: Date, pool?: Pool): Promise<void> {
  for (let i = 0; i < contracts.length; i += 500) {
    const chunk = contracts.slice(i, i + 500);
    const values: unknown[] = [];
    const rows = chunk.map((c, j) => {
      values.push(c.symbol, c.underlying, c.side, c.strike, new Date(c.expiry), c.unit, c.status, seenAt);
      const o = j * 8;
      return `($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6},$${o + 7},$${o + 8},$${o + 8})`;
    });
    await db(pool).query(
      `INSERT INTO option_contracts (symbol, underlying, side, strike, expiry, unit, status, first_seen, last_seen)
       VALUES ${rows.join(",")}
       ON CONFLICT (symbol) DO UPDATE SET status = EXCLUDED.status, last_seen = EXCLUDED.last_seen, unit = EXCLUDED.unit`,
      values,
    );
  }
}

export async function insertMarkCandles(symbol: string, timeframe: string, candles: MarkCandle[], pool?: Pool): Promise<number> {
  let n = 0;
  for (let i = 0; i < candles.length; i += 1000) {
    const chunk = candles.slice(i, i + 1000);
    const values: unknown[] = [];
    const rows = chunk.map((c, j) => {
      values.push(new Date(c.time * 1000), symbol, timeframe, c.open, c.high, c.low, c.close);
      const o = j * 7;
      return `($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6},$${o + 7})`;
    });
    // The newest candle may still be forming: later passes overwrite it.
    const r = await db(pool).query(
      `INSERT INTO option_mark_candles (ts, symbol, timeframe, open, high, low, close)
       VALUES ${rows.join(",")}
       ON CONFLICT (ts, symbol, timeframe) DO UPDATE SET open = EXCLUDED.open, high = EXCLUDED.high, low = EXCLUDED.low, close = EXCLUDED.close`,
      values,
    );
    n += r.rowCount ?? 0;
  }
  return n;
}

export async function insertMarks(ts: Date, marks: OptionMark[], indexOf: (symbol: string) => number | null, pool?: Pool): Promise<number> {
  let n = 0;
  for (let i = 0; i < marks.length; i += 500) {
    const chunk = marks.slice(i, i + 500);
    const values: unknown[] = [];
    const rows = chunk.map((m, j) => {
      values.push(ts, m.symbol, m.markPrice, m.markIV, m.bidIV, m.askIV, m.delta, m.gamma, m.theta, m.vega, indexOf(m.symbol));
      const o = j * 11;
      return `(${Array.from({ length: 11 }, (_, k) => `$${o + k + 1}`).join(",")})`;
    });
    const r = await db(pool).query(
      `INSERT INTO option_marks (ts, symbol, mark_price, mark_iv, bid_iv, ask_iv, delta, gamma, theta, vega, index_price)
       VALUES ${rows.join(",")}
       ON CONFLICT (ts, symbol) DO UPDATE SET mark_price = EXCLUDED.mark_price, mark_iv = EXCLUDED.mark_iv, bid_iv = EXCLUDED.bid_iv,
         ask_iv = EXCLUDED.ask_iv, delta = EXCLUDED.delta, gamma = EXCLUDED.gamma, theta = EXCLUDED.theta, vega = EXCLUDED.vega,
         index_price = EXCLUDED.index_price`,
      values,
    );
    n += r.rowCount ?? 0;
  }
  return n;
}

/** Latest stored candle open time (unix seconds) per symbol. */
export async function latestCandleTimes(timeframe: string, pool?: Pool): Promise<Map<string, number>> {
  const r = await db(pool).query<{ symbol: string; ts: Date }>(
    `SELECT symbol, max(ts) AS ts FROM option_mark_candles WHERE timeframe = $1 GROUP BY symbol`, [timeframe]);
  return new Map(r.rows.map((x) => [x.symbol, Math.floor(new Date(x.ts).getTime() / 1000)]));
}

/** Expired contracts without a recorded settlement. */
export async function unsettledExpired(now: Date, pool?: Pool): Promise<Array<{ symbol: string; underlying: string; side: "CALL" | "PUT"; strike: number; expiry: Date }>> {
  const r = await db(pool).query(
    `SELECT symbol, underlying, side, strike, expiry FROM option_contracts
     WHERE expiry <= $1 AND settlement_price IS NULL AND expiry > $1::timestamptz - INTERVAL '30 days'`, [now]);
  return r.rows;
}

export async function setSettlement(symbol: string, price: number, result: string, pool?: Pool): Promise<void> {
  await db(pool).query(`UPDATE option_contracts SET settlement_price = $2, settlement_result = $3 WHERE symbol = $1`, [symbol, price, result]);
}

export async function startRun(at: Date, pool?: Pool) {
  await db(pool).query(`INSERT INTO option_record_runs (started_at) VALUES ($1) ON CONFLICT DO NOTHING`, [at]);
}
export async function finishRun(at: Date, stats: { contracts: number; candles: number; marks: number; error?: string | null }, pool?: Pool) {
  await db(pool).query(
    `UPDATE option_record_runs SET finished_at = now(), contracts = $2, candles = $3, marks = $4, error = $5 WHERE started_at = $1`,
    [at, stats.contracts, stats.candles, stats.marks, stats.error ?? null]);
}

// ── Reads for the API ───────────────────────────────────────────────────────

export type RecordStatus = { lastRunAt: string | null; lastRunError: string | null; recordingSince: string | null };

/** How current the record is; null fields when nothing has been recorded. Never throws. */
export async function recordStatus(pool?: Pool): Promise<RecordStatus & { available: boolean }> {
  try {
    const [run, first] = await Promise.all([
      db(pool).query<{ finished_at: Date | null; error: string | null }>(
        `SELECT finished_at, error FROM option_record_runs WHERE finished_at IS NOT NULL ORDER BY started_at DESC LIMIT 1`),
      db(pool).query<{ ts: Date | null }>(`SELECT min(ts) AS ts FROM option_marks`),
    ]);
    return {
      available: true,
      lastRunAt: run.rows[0]?.finished_at ? new Date(run.rows[0].finished_at).toISOString() : null,
      lastRunError: run.rows[0]?.error ?? null,
      recordingSince: first.rows[0]?.ts ? new Date(first.rows[0].ts).toISOString() : null,
    };
  } catch {
    // Tables not created yet (setup:timescale not run).
    return { available: false, lastRunAt: null, lastRunError: null, recordingSince: null };
  }
}

export async function storedContract(symbol: string, pool?: Pool) {
  const r = await db(pool).query<{ symbol: string; underlying: string; side: string; strike: number; expiry: Date; settlement_price: number | null; settlement_result: string | null }>(
    `SELECT symbol, underlying, side, strike, expiry, settlement_price, settlement_result FROM option_contracts WHERE symbol = $1`, [symbol]);
  return r.rows[0] ?? null;
}

/** Stored mark candles bucketed to `bucketMs` (from the 1h record), oldest first. */
export async function storedMarkCandles(symbol: string, bucketMs: number, pool?: Pool): Promise<MarkCandle[]> {
  const r = await db(pool).query<{ bucket: Date; open: number; high: number; low: number; close: number }>(
    `SELECT time_bucket($2::interval, ts) AS bucket, first(open, ts) AS open, max(high) AS high, min(low) AS low, last(close, ts) AS close
     FROM option_mark_candles WHERE symbol = $1 AND timeframe = '1h'
     GROUP BY bucket ORDER BY bucket`, [symbol, `${Math.round(bucketMs / 1000)} seconds`]);
  return r.rows.map((x) => ({ time: Math.floor(new Date(x.bucket).getTime() / 1000), open: x.open, high: x.high, low: x.low, close: x.close }));
}

/** Recorded hourly implied volatility (mark IV), oldest first. */
export async function storedIv(symbol: string, pool?: Pool): Promise<Array<{ time: number; value: number }>> {
  const r = await db(pool).query<{ ts: Date; mark_iv: number }>(
    `SELECT ts, mark_iv FROM option_marks WHERE symbol = $1 AND mark_iv IS NOT NULL ORDER BY ts`, [symbol]);
  return r.rows.map((x) => ({ time: Math.floor(new Date(x.ts).getTime() / 1000), value: x.mark_iv }));
}
