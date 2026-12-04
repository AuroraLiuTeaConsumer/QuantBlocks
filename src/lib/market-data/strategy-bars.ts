/**
 * Shared bar resolution logic for strategies.
 *
 * Extracted from the bars API route so the indicators route can reuse the
 * same data-source resolution (real → resample → synthetic / real-empty) with
 * byte-identical semantics. The bars route is now a thin wrapper that parses
 * query params, loads the strategy, calls resolveStrategyBars, and returns the
 * HTTP response with the X-Data-Source header.
 */

import { getTimescaleRepo } from "@/lib/market-data/storage/timescale.repo";
import { resolveInstrument, isTimeframe, TIMEFRAMES, TIMEFRAME_MS } from "@/lib/market-data/types";
import type { Timeframe } from "@/lib/market-data/types";

// ── Public types ─────────────────────────────────────────────────────────────

/** Bar shape expected by TwoPaneChart / lightweight-charts. */
export type BarItem = {
  time: number; // UTC seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

export interface ResolveBarsParams {
  /** Display timeframe (falls back to strategy.timeframe upstream). */
  timeframe: string;
  /** Already clamped 1..2000 by the caller. */
  limit: number;
  /** ISO inclusive lower bound. */
  start?: string | null;
  /** ISO exclusive anchor. */
  end?: string | null;
  /** Force finer-series resample even if exact series exists. */
  resample?: boolean;
}

export interface ResolveBarsResult {
  bars: BarItem[];
  /** Exact value that becomes the X-Data-Source response header. */
  source: string;
}

// ── Private helpers ───────────────────────────────────────────────────────────

function generateSyntheticBars(barSpacingSec: number, limit: number): BarItem[] {
  const nowSec = Math.floor(Date.now() / 1_000);
  const startSec = nowSec - (limit - 1) * barSpacingSec;

  const bars: BarItem[] = [];
  let price = 40_000 + Math.random() * 10_000;

  for (let i = 0; i < limit; i++) {
    const open = price;
    const change = (Math.random() - 0.48) * 800;
    const close = Math.max(1_000, open + change);
    bars.push({
      time: startSec + i * barSpacingSec,
      open,
      high: Math.max(open, close) + Math.random() * 200,
      low: Math.min(open, close) - Math.random() * 200,
      close,
      volume: Math.floor(Math.random() * 100) + 10,
    });
    price = close;
  }

  return bars;
}

/** Build calendar-aligned OHLC bars from a genuinely finer stored series. */
export function resampleBars(bars: BarItem[], timeframeMs: number): BarItem[] {
  const buckets = new Map<number, BarItem>();

  for (const bar of bars) {
    const bucketTime = Math.floor((bar.time * 1_000) / timeframeMs) * timeframeMs / 1_000;
    const current = buckets.get(bucketTime);
    if (!current) {
      buckets.set(bucketTime, { ...bar, time: bucketTime });
      continue;
    }
    current.high = Math.max(current.high, bar.high);
    current.low = Math.min(current.low, bar.low);
    current.close = bar.close;
    current.volume = (current.volume ?? 0) + (bar.volume ?? 0);
  }

  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

/** Convert raw Candle rows from TimescaleDB to BarItem[]. */
export const toBars = (
  rows: {
    openTime: Date;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }[],
): BarItem[] =>
  rows.map((c) => ({
    time: Math.floor(c.openTime.getTime() / 1_000),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
  }));

// ── Main export ───────────────────────────────────────────────────────────────

/**
 * Resolve bars for a strategy, with identical semantics to the bars API route.
 *
 * Data priority:
 *   1. Exact TimescaleDB candles for the requested interval
 *   2. Calendar-aligned resampling from an available finer real series
 *   3. Synthetic random-walk bars (non-anchored requests only)
 *
 * When `params.end` is set but no real candles exist, returns
 * `{ bars: [], source: "real-empty" }` so the caller can leave the chart blank
 * rather than planting synthetic bars before old replay prices.
 */
export async function resolveStrategyBars(
  strategy: { instrument: string; timeframe: string },
  params: ResolveBarsParams,
): Promise<ResolveBarsResult> {
  const {
    timeframe: timeframeParam,
    limit,
    start: startParam,
    end: endParam,
    resample: forceResample = false,
  } = params;

  const endParamDate = endParam ? new Date(endParam) : null;
  const hasExplicitAnchor = endParamDate != null && !Number.isNaN(endParamDate.getTime());
  const anchorEnd = hasExplicitAnchor ? endParamDate : new Date();
  const startParamDate = startParam ? new Date(startParam) : null;
  const hasExplicitStart = startParamDate != null && !Number.isNaN(startParamDate.getTime());

  // ── Attempt real data from TimescaleDB ─────────────────────────────────────

  const mapping = resolveInstrument(strategy.instrument);
  const tf = isTimeframe(timeframeParam) ? (timeframeParam as Timeframe) : null;

  if (mapping && tf) {
    try {
      const repo = getTimescaleRepo();
      const endTime = anchorEnd;
      const timeframeMs = TIMEFRAME_MS[tf];

      // queryCandles returns rows in ascending order before applying `limit`.
      // Starting from a fixed 90-day boundary therefore returned the *oldest*
      // `limit` rows in that window, leaving a large gap before an anchored
      // paper replay. Restrict the range to the final `limit` candle slots so
      // the seed ends immediately before the replay cursor.
      const lastOpenTimeMs = Math.floor((endTime.getTime() - 1) / timeframeMs) * timeframeMs;
      const startTime = new Date(Math.max(
        lastOpenTimeMs - (limit - 1) * timeframeMs,
        hasExplicitStart ? startParamDate.getTime() : -Infinity,
      ));

      const candles = forceResample
        ? []
        : await repo.queryCandles({
            exchange: mapping.exchange,
            symbol: mapping.symbol,
            timeframe: tf,
            startTime,
            endTime,
            limit,
          });

      if (candles.length > 0) {
        return {
          bars: toBars(candles),
          source: `real:${mapping.exchange}:${mapping.symbol}`,
        };
      }

      // Historical ingestion is strategy-driven, so a selected display
      // interval may not have its own stored series. A finer stored series can
      // still produce the requested candles exactly; a coarser one cannot and
      // must never be split into invented prices.
      const strategyTf = isTimeframe(strategy.timeframe) ? strategy.timeframe : null;
      const finerTimeframes = TIMEFRAMES
        .filter((candidate) => TIMEFRAME_MS[candidate] < timeframeMs && timeframeMs % TIMEFRAME_MS[candidate] === 0)
        .sort((a, b) => TIMEFRAME_MS[b] - TIMEFRAME_MS[a]);
      const sourceCandidates = [
        ...(strategyTf && finerTimeframes.includes(strategyTf) ? [strategyTf] : []),
        ...finerTimeframes,
      ].filter((candidate, index, all) => all.indexOf(candidate) === index);

      for (const sourceTimeframe of sourceCandidates) {
        // Aggregate in TimescaleDB (first open, max high, min low, last close,
        // summed volume — the same as resampleBars). Every timeframe divides a
        // day, so time_bucket's buckets match the epoch-aligned candle grid.
        // Loading every source row instead took ~8 s for 5 years of 1d bars.
        const sourceCandles = await repo.queryBucketedCandles({
          exchange: mapping.exchange,
          symbol: mapping.symbol,
          timeframe: sourceTimeframe,
          startTime,
          endTime,
          bucketMs: timeframeMs,
        });
        if (sourceCandles.length === 0) continue;

        const resampled = toBars(sourceCandles);
        if (resampled.length === 0) continue;

        return {
          bars: resampled,
          source: `real:${mapping.exchange}:${mapping.symbol}:resampled-${sourceTimeframe}`,
        };
      }
    } catch (err) {
      // TimescaleDB not yet set up or no data — fall through to synthetic
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[strategy-bars] Real data unavailable, using synthetic: ${msg}`);
    }
  }

  // An explicit `end` is used to seed a real-data paper replay. If no real
  // candles exist before that cursor, synthetic bars generated near Date.now()
  // would put 2026 timestamps beside 2020 replay prices and prevent older real
  // bars from appending. Leave the chart empty instead.
  if (hasExplicitAnchor) {
    return { bars: [], source: "real-empty" };
  }

  // ── Synthetic fallback ─────────────────────────────────────────────────────

  const barSpacingSec = isTimeframe(timeframeParam)
    ? TIMEFRAME_MS[timeframeParam] / 1000
    : TIMEFRAME_MS["1h"] / 1000;

  return {
    bars: generateSyntheticBars(barSpacingSec, limit),
    source: "synthetic",
  };
}
