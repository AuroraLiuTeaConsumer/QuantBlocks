import { NextRequest, NextResponse } from "next/server";
import {
  buildChain, chainOpenInterest, optionContracts, optionMarks, optionTickers, summarizeUnderlyings, underlyingIndex,
} from "@/lib/market-data/binance-options";
import { recordStatus } from "@/lib/market-data/options-store";

export const dynamic = "force-dynamic";

/**
 * GET /api/markets/binance-options?underlying=BTCUSDT&expiry=<ms>
 *
 * Listed underlyings with their expiries, plus one option chain (default: the
 * largest underlying's nearest expiry) with live mark, IV, delta, bid/ask and
 * open interest, and the status of QuantBlocks' options record.
 * Prices are Binance mark (model) prices in USDT. Browse-only.
 */
export async function GET(req: NextRequest) {
  try {
    const contracts = await optionContracts();
    const underlyings = summarizeUnderlyings(contracts);
    const q = req.nextUrl.searchParams;
    const u = underlyings.find((x) => x.underlying === q.get("underlying")) ?? underlyings[0];
    if (!u) return NextResponse.json({ error: "Binance lists no option contracts right now." }, { status: 502 });
    const wanted = Number(q.get("expiry"));
    const expiry = u.expiries.find((e) => e.expiry === wanted)?.expiry ?? u.expiries[0].expiry;

    const [marks, tickers, oi, index, record] = await Promise.all([
      optionMarks(),
      // Bid/ask and open interest are extras: the chain still shows without them.
      optionTickers().catch(() => new Map()),
      chainOpenInterest(u.base, expiry).catch(() => new Map<string, number>()),
      underlyingIndex(u.underlying).catch(() => null),
      recordStatus(),
    ]);
    return NextResponse.json({
      underlyings,
      chain: { underlying: u.underlying, base: u.base, expiry, index, rows: buildChain(contracts, u.underlying, expiry, marks, tickers, oi) },
      record,
      asOf: new Date().toISOString(),
    });
  } catch (e) {
    return NextResponse.json({ error: `Could not load Binance options: ${e instanceof Error ? e.message : String(e)}` }, { status: 502 });
  }
}
