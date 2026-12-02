import { getTimescalePool } from "../storage/timescale.client";
import { getTimescaleRepo } from "../storage/timescale.repo";
import { TIMEFRAME_MS, type Candle, type Timeframe } from "../types";
import { candleChannel, encodeCandleMsg } from "../../redis/channels";
import { getRedisPublisher } from "../../redis/client";
import {
  QUOTE_STALE_MS,
  type Quote,
  type LiveExchange,
  type LiveMarket,
  type LiveSnapshot,
  type FeedStatus,
  type SeriesStatus,
} from "./types";

export async function writeQuote(q: Quote) {
  await getTimescalePool().query(
    `INSERT INTO live_quotes VALUES ($1,$2,$3,$4)
    ON CONFLICT(exchange,symbol) DO UPDATE SET payload=EXCLUDED.payload, observed_at=EXCLUDED.observed_at
    WHERE live_quotes.observed_at <= EXCLUDED.observed_at`,
    [q.exchange, q.symbol, JSON.stringify(q), new Date(q.observedAt)],
  );
}
export async function writeFeed(exchange: LiveExchange, connected: boolean, error: string | null) {
  await getTimescalePool().query(
    `INSERT INTO live_feeds VALUES($1,now(),$2,$3)
    ON CONFLICT(exchange) DO UPDATE SET heartbeat=EXCLUDED.heartbeat,connected=$2,error=$3`,
    [exchange, connected, error],
  );
}
export async function writeCandles(candles: Candle[]) {
  const valid = candles.filter(
    (c) => c.openTime.getTime() + TIMEFRAME_MS[c.timeframe] <= Date.now(),
  );
  if (!valid.length) return;
  await getTimescaleRepo().insertCandles(valid);
  const latest = new Map<string, Candle>();
  for (const c of valid) {
    const key = `${c.exchange}:${c.symbol}:${c.timeframe}`;
    if (!latest.has(key) || latest.get(key)!.openTime < c.openTime) latest.set(key, c);
  }
  for (const c of latest.values())
    await getTimescalePool().query(
      `UPDATE live_series SET latest_closed_at=GREATEST(latest_closed_at,$4) WHERE exchange=$1 AND symbol=$2 AND timeframe=$3`,
      [c.exchange, c.symbol, c.timeframe, c.openTime],
    );
  // Notify only after storage succeeds. Sweeps recover lost Redis notifications.
  for (const c of valid)
    await getRedisPublisher()
      .publish(
        candleChannel(c.exchange, c.symbol, c.timeframe),
        encodeCandleMsg({
          exchange: c.exchange,
          symbol: c.symbol,
          timeframe: c.timeframe,
          openTime: c.openTime.getTime(),
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        }),
      )
      .catch(() => undefined);
}
export async function ensureSeries(m: LiveMarket, tf: Timeframe) {
  const existing = await getTimescalePool().query(
    "SELECT 1 FROM live_series WHERE exchange=$1 AND symbol=$2 AND timeframe=$3",
    [m.exchange, m.symbol, tf],
  );
  if (existing.rowCount) return;
  const repo = getTimescaleRepo();
  const latest = await repo.getLatestOpenTime(m.exchange, m.symbol, tf);
  const width = TIMEFRAME_MS[tf];
  const boundary = Math.floor(Date.now() / width) * width;
  const start = latest
    ? Math.min(latest.getTime() + width, boundary - 2 * width)
    : boundary - 500 * width;
  await getTimescalePool().query(
    `INSERT INTO live_series(exchange,symbol,timeframe,repair_cursor,latest_closed_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
    [m.exchange, m.symbol, tf, new Date(start), latest],
  );
}
export async function readCursor(m: LiveMarket, tf: Timeframe): Promise<number> {
  const r = await getTimescalePool().query(
    `SELECT repair_cursor FROM live_series WHERE exchange=$1 AND symbol=$2 AND timeframe=$3`,
    [m.exchange, m.symbol, tf],
  );
  return new Date(r.rows[0].repair_cursor).getTime();
}
export async function writeCursor(
  m: LiveMarket,
  tf: Timeframe,
  cursor: number,
  error: string | null,
) {
  await getTimescalePool().query(
    `UPDATE live_series SET repair_cursor=$4,error=$5 WHERE exchange=$1 AND symbol=$2 AND timeframe=$3`,
    [m.exchange, m.symbol, tf, new Date(cursor), error],
  );
}
let sparkCache: { at: number; values: Map<string, number[]> } | undefined;
export async function readSnapshot(): Promise<LiveSnapshot> {
  const pool = getTimescalePool();
  const now = Date.now();
  const [quotes, feeds, series, markets] = await Promise.all([
    pool.query<{ payload: Quote }>(
      "SELECT q.payload FROM live_quotes q JOIN live_markets m USING(exchange,symbol) WHERE m.active",
    ),
    pool.query<FeedStatus>("SELECT exchange,heartbeat,connected,error FROM live_feeds"),
    pool.query(
      `SELECT s.exchange,s.symbol,s.timeframe,s.repair_cursor AS cursor,s.error,s.latest_closed_at AS latest FROM live_series s JOIN live_markets m USING(exchange,symbol) WHERE m.active`,
    ),
    pool.query<LiveMarket>(
      "SELECT exchange,symbol,coin,instrument,equity FROM live_markets WHERE active",
    ),
  ]);
  if (!sparkCache || now - sparkCache.at > 60000) {
    const points = await pool.query(
      `SELECT c.exchange,c.symbol,c.close FROM candles c JOIN live_markets m USING(exchange,symbol)
      WHERE m.active AND c.timeframe='1h' AND c.open_time >= $1 AND c.open_time < $2 ORDER BY c.open_time`,
      [new Date(now - 7 * 86400000), new Date(now)],
    );
    const values = new Map<string, number[]>();
    for (const r of points.rows) {
      const key = `${r.exchange}:${r.symbol}`;
      const v = values.get(key) ?? [];
      v.push(r.close);
      values.set(key, v);
    }
    sparkCache = { at: now, values };
  }
  const quoteMap = new Map(
    quotes.rows.map((r) => [`${r.payload.exchange}:${r.payload.symbol}`, r.payload]),
  );
  const rows = markets.rows.flatMap((m) => {
    const key = `${m.exchange}:${m.symbol}`,
      q = quoteMap.get(key);
    if (!q) return [];
    return [
      {
        ...m,
        ...q,
        stale: now - q.observedAt > QUOTE_STALE_MS,
        spark: sparkCache!.values.get(key) ?? [],
      },
    ];
  });
  return {
    now,
    rows,
    feeds: feeds.rows,
    marketCount: markets.rows.length,
    series: series.rows.map((s) => ({
      ...s,
      stale:
        !s.latest ||
        now - new Date(s.latest).getTime() > TIMEFRAME_MS[s.timeframe as Timeframe] + 90_000,
    })) as SeriesStatus[],
  };
}
