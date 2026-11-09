import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveStrategyBars } from "@/lib/market-data/strategy-bars";

// Re-export so any code that imported BarItem from this module keeps working.
export type { BarItem } from "@/lib/market-data/strategy-bars";

const DEFAULT_TIMEFRAME = "1h";
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 2_000;

/**
 * GET /api/strategies/:id/bars?timeframe=<string>&limit=<number>
 *
 * Returns BarItem[] (time in UTC seconds) for the strategy's instrument.
 *
 * Data priority:
 *   1. Exact TimescaleDB candles for the requested interval
 *   2. Calendar-aligned resampling from an available finer real series
 *   3. Synthetic random-walk bars for unanchored requests only
 *
 * The X-Data-Source response header tells the client which source was used.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const strategy = await prisma.strategy.findFirst({ where: { id, deletedAt: null } });
  if (!strategy) {
    return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
  }

  const { searchParams } = new URL(req.url);
  const timeframe =
    searchParams.get("timeframe") ?? strategy.timeframe ?? DEFAULT_TIMEFRAME;
  const limitRaw = searchParams.get("limit");
  const limit = Math.min(
    Math.max(1, limitRaw ? parseInt(limitRaw, 10) : DEFAULT_LIMIT),
    MAX_LIMIT,
  );

  if (Number.isNaN(limit)) {
    return NextResponse.json({ error: "Invalid limit parameter" }, { status: 400 });
  }

  const result = await resolveStrategyBars(strategy, {
    timeframe,
    limit,
    start: searchParams.get("start"),
    end: searchParams.get("end"),
    resample: searchParams.get("resample") === "true",
  });

  return NextResponse.json(result.bars, {
    headers: { "X-Data-Source": result.source },
  });
}
