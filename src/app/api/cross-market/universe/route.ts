import { NextRequest, NextResponse } from "next/server";
import { loadStoredUniverse } from "@/lib/market-data/universe";
import { isTimeframe } from "@/lib/market-data/types";
import type { Exchange } from "@/lib/market-data/types";

/**
 * GET /api/cross-market/universe?exchange=binance&timeframe=1d&minBars=120
 *
 * What is actually stored, which is what a cross-market run can trade. This is
 * deliberately the database's view and not the exchange's: a symbol listed
 * today with no stored history cannot be backtested, and a symbol that was
 * delisted but whose history we hold can.
 */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const exchange = (sp.get("exchange") ?? "binance") as Exchange;
  const timeframe = sp.get("timeframe") ?? "1d";
  const minBars = Number(sp.get("minBars") ?? "120");

  if (!isTimeframe(timeframe)) {
    return NextResponse.json({ error: `Invalid timeframe "${timeframe}".` }, { status: 400 });
  }
  if (!Number.isFinite(minBars) || minBars < 1) {
    return NextResponse.json({ error: "minBars must be a positive number." }, { status: 400 });
  }

  try {
    const series = await loadStoredUniverse({ exchange, timeframe, minBars });

    return NextResponse.json({
      exchange,
      timeframe,
      minBars,
      count: series.length,
      oldestBar: series.reduce<string | null>(
        (acc, s) => (acc == null || s.firstBar.toISOString() < acc ? s.firstBar.toISOString() : acc),
        null,
      ),
      newestBar: series.reduce<string | null>(
        (acc, s) => (acc == null || s.lastBar.toISOString() > acc ? s.lastBar.toISOString() : acc),
        null,
      ),
      series: series.map((s) => ({
        symbol: s.symbol,
        barCount: s.barCount,
        firstBar: s.firstBar.toISOString(),
        lastBar: s.lastBar.toISOString(),
      })),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json(
      { error: `Failed to read stored universe: ${message}` },
      { status: 500 },
    );
  }
}
