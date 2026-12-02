import "../src/server/jobs/load-env";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { normalizeCandle } from "../src/lib/market-data/live/adapters";
import { repairWindow } from "../src/lib/market-data/live/repair";
import { readCursor, writeCandles, writeQuote } from "../src/lib/market-data/live/store";

async function main() {
  const admin = new Pool({ connectionString: process.env.DATABASE_URL });
  const schema = `live_verify_${Date.now()}`;
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    options: `-c search_path=${schema}`,
  });
  global.__timescalePool = pool;
  // Isolated real PostgreSQL tables: production history and live collector remain untouched.
  delete process.env.REDIS_URL;
  try {
    await pool.query(`CREATE TABLE candles (LIKE public.candles INCLUDING DEFAULTS INCLUDING CONSTRAINTS);
      ALTER TABLE candles ADD PRIMARY KEY(open_time,exchange,symbol,timeframe);`);
    await pool.query(await readFile("db/migrations/timescale/006_live_market_data.sql", "utf8"));
    const m = {
      exchange: "binance" as const,
      symbol: "BTC/USDT:USDT",
      coin: "BTC",
      instrument: "BTC-PERP",
    };
    await pool.query(
      "INSERT INTO live_series(exchange,symbol,timeframe,repair_cursor) VALUES($1,$2,'1m',$3)",
      [m.exchange, m.symbol, new Date(60000)],
    );
    const bars = [60000, 120000, 180000].map(
      (t) => normalizeCandle(m, "1m", [t, 100, 110, 90, 105, 42])!,
    );
    await Promise.all(Array.from({ length: 8 }, () => writeCandles(bars)));
    assert.equal(Number((await pool.query("SELECT count(*) FROM candles")).rows[0].count), 3);
    assert.equal(await readCursor(m, "1m"), 60000, "WS writes must not advance repair checkpoint");
    await pool.query("DELETE FROM candles WHERE open_time=$1", [new Date(120000)]);
    assert.equal(await repairWindow(m, "1m", 60000, 240000, async () => []), 120000);
    await assert.rejects(
      repairWindow(m, "1m", 120000, 240000, async () => {
        throw new Error("simulated provider outage");
      }),
    );
    assert.equal(await readCursor(m, "1m"), 120000);
    await pool.query("ALTER TABLE candles ADD CONSTRAINT fail_insert CHECK (close < 0) NOT VALID");
    await assert.rejects(repairWindow(m, "1m", 120000, 240000, async () => bars.slice(1)));
    assert.equal(await readCursor(m, "1m"), 120000, "failed writes must not checkpoint");
    await pool.query("ALTER TABLE candles DROP CONSTRAINT fail_insert");
    assert.equal(
      await repairWindow(m, "1m", await readCursor(m, "1m"), 240000, async () => bars.slice(1)),
      240000,
    );
    assert.equal(Number((await pool.query("SELECT count(*) FROM candles")).rows[0].count), 3);
    const quote = {
      ...m,
      price: 100,
      changePct: 0,
      quoteVolume: 1,
      fundingRate: 0,
      fundingIntervalHours: 8,
      priceKind: "last" as const,
      observedAt: 2000,
    };
    await writeQuote(quote);
    await writeQuote({ ...quote, price: 90, observedAt: 1000 });
    assert.equal((await pool.query("SELECT payload FROM live_quotes")).rows[0].payload.price, 100);
    console.log(
      "PASS: concurrent idempotent inserts, missing-bar checkpoint, provider failure, DB insert failure, durable retry, monotonic quotes (real PostgreSQL)",
    );
  } finally {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
