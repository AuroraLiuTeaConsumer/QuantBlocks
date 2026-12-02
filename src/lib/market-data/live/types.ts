import { INSTRUMENT_MAP, TIMEFRAMES, type Timeframe } from "../types";
export type LiveExchange = "binance" | "hyperliquid";
export interface LiveMarket {
  exchange: LiveExchange;
  symbol: string;
  coin: string;
  instrument: string | null;
  equity?: boolean;
}
export interface Quote {
  exchange: LiveExchange;
  symbol: string;
  price: number;
  changePct: number | null;
  quoteVolume: number | null;
  fundingRate: number | null;
  fundingIntervalHours: number | null;
  priceKind: "last" | "mid" | "mark";
  observedAt: number;
}
export interface LiveRow extends Omit<LiveMarket, "exchange">, Quote {
  stale: boolean;
  spark: number[];
}
export interface FeedStatus {
  exchange: LiveExchange;
  heartbeat: string;
  connected: boolean;
  error: string | null;
}
export interface SeriesStatus {
  exchange: LiveExchange;
  symbol: string;
  timeframe: Timeframe;
  latest: string | null;
  cursor: string | null;
  error: string | null;
  stale: boolean;
}
export interface LiveSnapshot {
  marketCount: number;
  rows: LiveRow[];
  feeds: FeedStatus[];
  series: SeriesStatus[];
  now: number;
}
export const QUOTE_STALE_MS = 30_000;
export const SUPPORTED_TIMEFRAMES = TIMEFRAMES;

/** Defaults match the single-market selector. Additional coins are opt-in. */
export function configuredMarkets(
  env: Record<string, string | undefined> = process.env,
): LiveMarket[] {
  const result: LiveMarket[] = [];
  for (const exchange of ["binance", "hyperliquid"] as const) {
    const configured =
      env[exchange === "binance" ? "LIVE_BINANCE_COINS" : "LIVE_HYPERLIQUID_COINS"];
    const coins =
      configured !== undefined
        ? configured
            .split(",")
            .map((c) => c.trim().toUpperCase())
            .filter(Boolean)
        : Object.values(INSTRUMENT_MAP)
            .filter((m) => m.exchange === exchange)
            .map((m) => m.symbol.split("/")[0]);
    for (const coin of new Set(coins)) {
      if (!/^[A-Z0-9]+$/.test(coin)) throw new Error(`Invalid ${exchange} coin: ${coin}`);
      // Keep the existing internal HL symbol convention; quotes are USD/USDC on the UI.
      const symbol = `${coin}/USDT:USDT`;
      const instrument =
        Object.entries(INSTRUMENT_MAP).find(
          ([, m]) => m.exchange === exchange && m.symbol === symbol,
        )?.[0] ?? null;
      result.push({ exchange, symbol, coin, instrument });
    }
  }
  if (!result.length) throw new Error("Configure at least one live market");
  if (result.filter((m) => m.exchange === "hyperliquid").length * TIMEFRAMES.length > 900)
    throw new Error("Hyperliquid subscription budget exceeded (maximum 112 configured coins)");
  return result;
}
