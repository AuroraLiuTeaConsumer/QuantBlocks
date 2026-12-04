import { NextResponse } from "next/server";
import { binanceFutures } from "@/lib/market-data/binance-futures";

export const dynamic = "force-dynamic";

/** GET /api/markets/binance-futures — every Binance USDT-margined perpetual, by 24h volume. */
export async function GET() {
  try {
    const markets = await binanceFutures();
    return NextResponse.json({ markets }, { headers: { "Cache-Control": "private, max-age=60" } });
  } catch (e) {
    return NextResponse.json(
      { error: `Could not load Binance futures markets: ${e instanceof Error ? e.message : String(e)}` },
      { status: 502 },
    );
  }
}
