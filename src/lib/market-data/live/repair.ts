import { TIMEFRAME_MS, type Candle, type Timeframe } from "../types";
import { getTimescaleRepo } from "../storage/timescale.repo";
import { contiguousEnd, fetchClosedCandles } from "./adapters";
import { writeCandles, writeCursor } from "./store";
import type { LiveMarket } from "./types";

/** Persist first, verify the stored prefix, then checkpoint. Safe after any partial failure. */
export async function repairWindow(
  market: LiveMarket,
  timeframe: Timeframe,
  cursor: number,
  end: number,
  fetchBars: (
    m: LiveMarket,
    tf: Timeframe,
    from: number,
    to: number,
  ) => Promise<Candle[]> = fetchClosedCandles,
): Promise<number> {
  const width = TIMEFRAME_MS[timeframe];
  const to = Math.min(end, cursor + 500 * width);
  await writeCandles(await fetchBars(market, timeframe, cursor, to));
  const stored = await getTimescaleRepo().queryExistingTimestamps(
    market.exchange,
    market.symbol,
    timeframe,
    new Date(cursor),
    new Date(to),
  );
  const next = contiguousEnd(
    cursor,
    width,
    stored.map((d) => d.getTime()),
  );
  await writeCursor(
    market,
    timeframe,
    next,
    next < to ? `Missing candle at ${new Date(next).toISOString()}; will retry` : null,
  );
  return next;
}
