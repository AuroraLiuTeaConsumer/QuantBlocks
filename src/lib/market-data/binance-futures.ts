/**
 * Binance USD-M futures catalog: every USDT-margined perpetual the exchange
 * lists, with 24h stats for the market picker, and the listing check used
 * wherever a market is chosen or traded.
 *
 * Server-only (fetches fapi.binance.com). Results are cached for a few
 * minutes; a failed refresh never returns a stale "tradable" answer for a
 * symbol that is no longer listed — it throws instead.
 */
import { BINANCE_HTTP, jsonRequest } from "./live/adapters";
import { binancePerpInstrument, resolveInstrument } from "./types";
import { isOptionSymbol, optionUnsupportedMessage } from "./binance-options";

export type BinanceFuture = {
  instrument: string; // "PEPE-PERP"
  symbol: string; // ccxt unified, "PEPE/USDT:USDT"
  exchangeSymbol: string; // "PEPEUSDT"
  base: string;
  /** Binance contract status: TRADING, SETTLING, PENDING_TRADING, CLOSE, … */
  status: string;
  tradable: boolean;
  /** Tokenised stock / commodity perpetuals ("TRADIFI_PERPETUAL"). */
  tradfi: boolean;
  onboardDate: number | null;
  lastPrice: number | null;
  changePct: number | null;
  quoteVolume: number | null;
};

type ExchangeInfoSymbol = {
  symbol: string;
  status: string;
  contractType: string;
  quoteAsset: string;
  baseAsset: string;
  onboardDate?: number;
};
type Ticker = { symbol: string; lastPrice: string; priceChangePercent: string; quoteVolume: string };

const TTL_MS = 5 * 60_000;
let cache: { at: number; list: BinanceFuture[] } | null = null;
let pending: Promise<BinanceFuture[]> | null = null;

async function load(): Promise<BinanceFuture[]> {
  const [info, tickers] = await Promise.all([
    jsonRequest(`${BINANCE_HTTP}/fapi/v1/exchangeInfo`) as Promise<{ symbols?: ExchangeInfoSymbol[] }>,
    (jsonRequest(`${BINANCE_HTTP}/fapi/v1/ticker/24hr`) as Promise<Ticker[]>).catch(() => [] as Ticker[]),
  ]);
  if (!Array.isArray(info.symbols)) throw new Error("Binance returned an invalid futures listing.");
  const stats = new Map((Array.isArray(tickers) ? tickers : []).map((t) => [t.symbol, t]));
  const num = (v: string | undefined) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  return info.symbols
    .filter((s) => s.quoteAsset === "USDT" && (s.contractType === "PERPETUAL" || s.contractType === "TRADIFI_PERPETUAL"))
    .map((s) => {
      const t = stats.get(s.symbol);
      return {
        instrument: binancePerpInstrument(s.baseAsset),
        symbol: `${s.baseAsset}/USDT:USDT`,
        exchangeSymbol: s.symbol,
        base: s.baseAsset,
        status: s.status,
        tradable: s.status === "TRADING",
        tradfi: s.contractType === "TRADIFI_PERPETUAL",
        onboardDate: s.onboardDate ?? null,
        lastPrice: num(t?.lastPrice),
        changePct: num(t?.priceChangePercent),
        quoteVolume: num(t?.quoteVolume),
      };
    })
    .sort((a, b) => (b.quoteVolume ?? -1) - (a.quoteVolume ?? -1));
}

/** All Binance USDT-margined perpetuals (listed or winding down), by 24h volume. */
export async function binanceFutures(): Promise<BinanceFuture[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.list;
  pending ??= load()
    .then((list) => {
      cache = { at: Date.now(), list };
      return list;
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

export class MarketNotTradableError extends Error {
  status = 422;
}

/**
 * Throw a user-facing error unless the instrument can be traded right now.
 * Binance markets must be listed and in TRADING status; other venues use the
 * fixed instrument map. Network failures are reported, not treated as "ok".
 */
export async function assertTradableInstrument(instrument: string): Promise<void> {
  if (isOptionSymbol(instrument)) throw new MarketNotTradableError(optionUnsupportedMessage(instrument));
  const mapping = resolveInstrument(instrument);
  if (!mapping) throw new MarketNotTradableError(`Unknown market "${instrument}". Use a Binance futures market such as BTC-PERP.`);
  if (mapping.exchange !== "binance") return;
  let list: BinanceFuture[];
  try {
    list = await binanceFutures();
  } catch (e) {
    throw new MarketNotTradableError(`Could not confirm ${instrument} with Binance: ${e instanceof Error ? e.message : String(e)}. Try again shortly.`);
  }
  const hit = list.find((f) => f.symbol === mapping.symbol);
  if (!hit) throw new MarketNotTradableError(`${instrument} is not a Binance USD-M perpetual. It may never have been listed or has been delisted.`);
  if (!hit.tradable) throw new MarketNotTradableError(`${instrument} is not trading on Binance (status ${hit.status}). It is being delisted or is not open yet.`);
}

/** Test hook. */
export function _resetBinanceFuturesCache() {
  cache = null;
  pending = null;
}
