/**
 * Shadow paper sessions: how live trading evaluates a strategy.
 *
 * A live session owns a hidden PaperSession (mode = "live-shadow") that runs
 * through the normal `advanceSession` path, so live signals come from the
 * exact engine that paper trading and backtests use. The paper worker ignores
 * this mode; the live worker advances it from closed candles in TimescaleDB.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { advanceSession, type AdvanceResult } from "@/lib/paper/advance";
import { createInitialState } from "@/lib/strategy/engine";
import { getTimescaleRepo } from "@/lib/market-data/storage/timescale.repo";
import { contiguousBars } from "@/lib/market-data/live/ordered-bars";
import { resolveInstrument, isTimeframe, TIMEFRAME_MS, type Exchange } from "@/lib/market-data/types";

export const SHADOW_MODE = "live-shadow";
const CATCH_UP_LIMIT = 500;
const WARMUP_BARS = 500;
const MIN_WARMUP_MS = 7 * 86_400_000;
const MAX_WARMUP_MS = 90 * 86_400_000;

/**
 * History replayed before the live edge so indicators are warm. Aligned to a
 * bar open: the cursor means "last processed bar", and the next bar must open
 * exactly one timeframe later.
 */
export function warmupStart(timeframe: string, now: Date): Date {
  const tf = isTimeframe(timeframe) ? TIMEFRAME_MS[timeframe] : 3_600_000;
  const span = Math.min(MAX_WARMUP_MS, Math.max(MIN_WARMUP_MS, tf * WARMUP_BARS));
  return new Date(Math.floor((now.getTime() - span) / tf) * tf);
}

export function shadowSessionData(
  strategy: { id: string; instrument: string; timeframe: string },
  initialEquity: number,
  now: Date,
): Prisma.PaperSessionUncheckedCreateInput {
  return {
    strategyId: strategy.id,
    status: "running",
    instrument: strategy.instrument,
    timeframe: strategy.timeframe,
    equity: initialEquity,
    useRealBars: true,
    barCursor: warmupStart(strategy.timeframe, now),
    engineState: JSON.parse(JSON.stringify(createInitialState(initialEquity))) as Prisma.InputJsonValue,
    mode: SHADOW_MODE,
    startedAt: now,
  };
}

/** Feed closed candles since the cursor into the shadow session. */
export type ShadowAdvance = AdvanceResult | { kind: "noop" } | { kind: "gap"; message: string };

export async function advanceShadow(shadowId: string): Promise<ShadowAdvance> {
  const session = await prisma.paperSession.findUnique({ where: { id: shadowId } });
  if (!session || session.status !== "running" || session.mode !== SHADOW_MODE) return { kind: "noop" };
  const mapping = resolveInstrument(session.instrument);
  if (!mapping || !isTimeframe(session.timeframe)) return { kind: "noop" };
  const candles = await getTimescaleRepo().queryCandles({
    exchange: mapping.exchange as Exchange,
    symbol: mapping.symbol,
    timeframe: session.timeframe,
    startTime: new Date((session.barCursor?.getTime() ?? 0) + 1),
    endTime: new Date(),
    limit: CATCH_UP_LIMIT,
  });
  const bars = contiguousBars(
    candles.map((c) => ({ openTime: c.openTime, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume })),
    session.barCursor,
    TIMEFRAME_MS[session.timeframe],
  );
  if (bars.length === 0) {
    if (candles.length === 0) return { kind: "noop" };
    // Newer candles exist but none follows the cursor: a hole in the data
    // (or a misaligned cursor). Waiting would stall silently forever.
    const next = new Date((session.barCursor?.getTime() ?? 0) + TIMEFRAME_MS[session.timeframe]);
    return {
      kind: "gap",
      message: `No ${session.timeframe} candle at ${next.toISOString()} for ${session.instrument}; the next stored one is ${candles[0].openTime.toISOString()}. Backfill the gap, then resume.`,
    };
  }
  return advanceSession(shadowId, bars);
}
