import { NextRequest, NextResponse } from "next/server";
import {
  fetchMarkCandles, isOptionSymbol, optionContracts, optionMarks, optionTickers, parseOptionSymbol,
  OPTION_INTERVAL_MS, OPTION_INTERVALS, OptionsHttpError, UNKNOWN_SYMBOL_CODE, type OptionInterval,
} from "@/lib/market-data/binance-options";
import { storedContract, storedIv, storedMarkCandles } from "@/lib/market-data/options-store";

export const dynamic = "force-dynamic";

const MAX_BARS = 1500;

/**
 * GET /api/markets/binance-options/candles?symbol=BTC-261225-85000-C&interval=1h
 *
 * Mark-price candles for one option, with recorded implied volatility.
 * - Listed contract: candles from Binance (`source: "binance"`).
 * - Expired contract: Binance no longer has it; candles come from QuantBlocks'
 *   own record (`source: "recorded"`, 1h record bucketed to the interval), or
 *   410 with an explanation when it was never recorded.
 */
export async function GET(req: NextRequest) {
  const symbol = req.nextUrl.searchParams.get("symbol") ?? "";
  const interval = (req.nextUrl.searchParams.get("interval") ?? "1h") as OptionInterval;
  if (!isOptionSymbol(symbol)) return NextResponse.json({ error: `"${symbol}" is not a Binance option symbol (e.g. BTC-261225-85000-C).` }, { status: 400 });
  if (!OPTION_INTERVALS.includes(interval)) return NextResponse.json({ error: `Interval must be one of ${OPTION_INTERVALS.join(", ")}.` }, { status: 400 });

  const iv = await storedIv(symbol).catch(() => []);
  let contracts;
  try {
    contracts = await optionContracts();
  } catch (e) {
    return NextResponse.json({ error: `Could not load Binance options: ${e instanceof Error ? e.message : String(e)}` }, { status: 502 });
  }
  const listed = contracts.find((c) => c.symbol === symbol);

  if (listed) {
    try {
      const startTime = Date.now() - MAX_BARS * OPTION_INTERVAL_MS[interval];
      const [candles, marks, tickers] = await Promise.all([
        fetchMarkCandles(symbol, interval, { startTime, maxBars: MAX_BARS }),
        optionMarks(),
        optionTickers().catch(() => new Map()),
      ]);
      return NextResponse.json({
        symbol, interval, source: "binance", candles, iv,
        contract: { underlying: listed.underlying, base: listed.base, side: listed.side, strike: listed.strike, expiry: listed.expiry, status: listed.status, unit: listed.unit, minQty: listed.minQty },
        live: { ...(marks.get(symbol) ?? {}), ...(tickers.get(symbol) ?? {}) },
      });
    } catch (e) {
      if (!(e instanceof OptionsHttpError && e.code === UNKNOWN_SYMBOL_CODE))
        return NextResponse.json({ error: `Could not load ${symbol} from Binance: ${e instanceof Error ? e.message : String(e)}` }, { status: 502 });
      // Expired between the listing and this request: fall through to the record.
    }
  }

  const stored = await storedContract(symbol).catch(() => null);
  const candles = stored ? await storedMarkCandles(symbol, OPTION_INTERVAL_MS[interval]).catch(() => []) : [];
  const parsed = parseOptionSymbol(symbol)!;
  const expiryMs = stored ? new Date(stored.expiry).getTime() : Date.parse(`${parsed.expiryDate}T08:00:00Z`);
  if (!candles.length) {
    const expired = expiryMs <= Date.now();
    return NextResponse.json({
      error: expired
        ? `${symbol} expired on ${new Date(expiryMs).toISOString().slice(0, 10)}. Binance deletes expired options' data and QuantBlocks has no recording of it.`
        : `${symbol} is not listed on Binance.`,
    }, { status: expired ? 410 : 404 });
  }
  return NextResponse.json({
    symbol, interval, source: "recorded", candles, iv,
    contract: {
      underlying: stored!.underlying, base: parsed.base, side: stored!.side, strike: stored!.strike, expiry: expiryMs, status: "EXPIRED",
      settlementPrice: stored!.settlement_price, settlementResult: stored!.settlement_result,
    },
    live: null,
  });
}
