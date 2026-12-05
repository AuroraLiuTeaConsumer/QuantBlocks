/**
 * Binance European options (eapi): contract list, option chains, live mark /
 * IV / greeks and mark-price candles.
 *
 * Browse-and-chart only. Option prices here are Binance's model mark price
 * (premium in USDT), not traded prices: Binance's trade candles are mostly
 * stale (most hours have no trades). Options cannot be used in strategies,
 * backtests, paper or live trading; `optionUnsupportedMessage` is the error
 * used wherever an option symbol is entered as a market.
 *
 * Binance deletes all data for an option when it expires, so anything older
 * comes from QuantBlocks' own record (options-store.ts, filled by
 * `npm run options:record`).
 */

export const BINANCE_OPTIONS_HTTP = "https://eapi.binance.com";

/** 'BTC-261225-85000-C' → base BTC, expiry 2026-12-25, strike 85000, call. */
const OPTION_SYMBOL = /^([A-Z0-9]{1,20})-(\d{2})(\d{2})(\d{2})-(\d+(?:\.\d+)?)-([CP])$/;

export type OptionSide = "CALL" | "PUT";

export function parseOptionSymbol(symbol: string): { base: string; expiryDate: string; strike: number; side: OptionSide } | null {
  const m = OPTION_SYMBOL.exec(symbol);
  if (!m) return null;
  return { base: m[1], expiryDate: `20${m[2]}-${m[3]}-${m[4]}`, strike: Number(m[5]), side: m[6] === "C" ? "CALL" : "PUT" };
}

export function isOptionSymbol(value: string): boolean {
  return OPTION_SYMBOL.test(value);
}

/** The error shown wherever an option is used as a strategy market. */
export function optionUnsupportedMessage(symbol: string): string {
  return `${symbol} is a Binance option. Options can be browsed and charted under Markets → Options, but strategies, backtests, paper trading and live trading only support perpetual futures.`;
}

// ── HTTP with Binance's request-weight budget ───────────────────────────────

/**
 * Binance allows 400 weight per minute per IP on eapi, shared by every
 * process on the host (the used-weight header counts them all). The web app
 * may use up to 360 and waits at most a few seconds before failing with a
 * clear error; the recorder stops at 200 so pages stay responsive while it runs.
 */
const budget = { weight: 360, maxWaitMs: 4_000 };
let usedWeight = 0;
let weightMinute = 0;

export function setOptionsWeightBudget(weight: number, maxWaitMs: number) {
  budget.weight = weight;
  budget.maxWaitMs = maxWaitMs;
}

export class OptionsHttpError extends Error {
  constructor(message: string, readonly status: number, readonly code?: number) {
    super(message);
  }
}

/** Binance's "symbol does not exist" code: also what an expired option returns. */
export const UNKNOWN_SYMBOL_CODE = -1121;

export async function eapi<T>(path: string, opts: { signal?: AbortSignal } = {}): Promise<T> {
  // Wait out the minute if we're near the budget (the header is authoritative).
  const minute = Math.floor(Date.now() / 60_000);
  if (minute !== weightMinute) { weightMinute = minute; usedWeight = 0; }
  if (usedWeight >= budget.weight) {
    const wait = (minute + 1) * 60_000 - Date.now() + 250;
    if (wait > budget.maxWaitMs)
      throw new OptionsHttpError(`Binance options rate limit reached (${usedWeight}/400 per minute). Try again in ${Math.ceil(wait / 1000)}s.`, 429);
    await new Promise((r) => setTimeout(r, wait));
    usedWeight = 0;
  }
  const res = await fetch(`${BINANCE_OPTIONS_HTTP}${path}`, { signal: opts.signal ?? AbortSignal.timeout(20_000) });
  const used = Number(res.headers.get("x-mbx-used-weight-1m"));
  if (Number.isFinite(used)) { weightMinute = Math.floor(Date.now() / 60_000); usedWeight = used; }
  const body = await res.json().catch(() => null) as unknown;
  if (!res.ok) {
    const err = body as { code?: number; msg?: string } | null;
    if (res.status === 429 || res.status === 418) usedWeight = 400;
    throw new OptionsHttpError(`Binance options HTTP ${res.status}${err?.msg ? `: ${err.msg}` : ""}`, res.status, err?.code);
  }
  return body as T;
}

/** Test hook. */
export function _resetOptionsClient() {
  usedWeight = 0;
  weightMinute = 0;
  cache.clear();
}

// ── Cached reads ────────────────────────────────────────────────────────────

const cache = new Map<string, { at: number; value: Promise<unknown> }>();
function cached<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as Promise<T>;
  const value = load();
  cache.set(key, { at: Date.now(), value });
  // A failed load is not cached.
  value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); });
  return value;
}

export type OptionContract = {
  symbol: string;
  underlying: string; // BTCUSDT
  base: string; // BTC
  side: OptionSide;
  strike: number;
  expiry: number; // ms
  unit: number;
  status: string;
  minQty: number;
};

type ExchangeInfo = {
  optionSymbols: Array<{
    symbol: string; underlying: string; side: OptionSide; strikePrice: string; expiryDate: number;
    unit: number; status: string; minQty: string;
  }>;
  optionContracts: Array<{ baseAsset: string; underlying: string }>;
};

export function optionContracts(): Promise<OptionContract[]> {
  return cached("exchangeInfo", 5 * 60_000, async () => {
    const info = await eapi<ExchangeInfo>("/eapi/v1/exchangeInfo");
    if (!Array.isArray(info?.optionSymbols)) throw new Error("Binance returned an invalid options listing.");
    const baseOf = new Map(info.optionContracts.map((c) => [c.underlying, c.baseAsset]));
    return info.optionSymbols.map((s) => ({
      symbol: s.symbol,
      underlying: s.underlying,
      base: baseOf.get(s.underlying) ?? s.underlying.replace(/USDT$/, ""),
      side: s.side,
      strike: Number(s.strikePrice),
      expiry: s.expiryDate,
      unit: Number(s.unit) || 1,
      status: s.status,
      minQty: Number(s.minQty),
    }));
  });
}

export type OptionMark = {
  symbol: string; markPrice: number; markIV: number | null; bidIV: number | null; askIV: number | null;
  delta: number | null; gamma: number | null; theta: number | null; vega: number | null;
};
const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** Mark, IV and greeks for every listed option (weight 5). */
export function optionMarks(ttlMs = 10_000): Promise<Map<string, OptionMark>> {
  return cached("mark", ttlMs, async () => {
    const rows = await eapi<Array<Record<string, string>>>("/eapi/v1/mark");
    return new Map(rows.map((r) => [r.symbol, {
      symbol: r.symbol, markPrice: Number(r.markPrice), markIV: num(r.markIV), bidIV: num(r.bidIV), askIV: num(r.askIV),
      delta: num(r.delta), gamma: num(r.gamma), theta: num(r.theta), vega: num(r.vega),
    }]));
  });
}

export type OptionTicker = { symbol: string; bid: number | null; ask: number | null; last: number | null; volume: number | null; changePct: number | null };

/** 24h stats and best bid/ask for every listed option (weight 40, so cached for a minute). */
export function optionTickers(): Promise<Map<string, OptionTicker>> {
  return cached("ticker", 60_000, async () => {
    const rows = await eapi<Array<Record<string, string>>>("/eapi/v1/ticker");
    return new Map(rows.map((r) => [r.symbol, {
      symbol: r.symbol, bid: num(r.bidPrice), ask: num(r.askPrice), last: num(r.lastPrice), volume: num(r.volume), changePct: num(r.priceChangePercent),
    }]));
  });
}

export function underlyingIndex(underlying: string): Promise<number | null> {
  return cached(`index:${underlying}`, 10_000, async () =>
    num((await eapi<{ indexPrice: string }>(`/eapi/v1/index?underlying=${encodeURIComponent(underlying)}`)).indexPrice));
}

/** Open interest (contracts) per symbol for one underlying + expiry. */
export function chainOpenInterest(base: string, expiry: number): Promise<Map<string, number>> {
  const d = new Date(expiry);
  const yymmdd = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  return cached(`oi:${base}:${yymmdd}`, 60_000, async () => {
    const rows = await eapi<Array<{ symbol: string; sumOpenInterest: string }>>(
      `/eapi/v1/openInterest?underlyingAsset=${encodeURIComponent(base)}&expiration=${yymmdd}`);
    return new Map(rows.map((r) => [r.symbol, Number(r.sumOpenInterest)]));
  });
}

// ── Chains ──────────────────────────────────────────────────────────────────

export type ChainSide = {
  symbol: string;
  status: string;
  mark: number | null;
  iv: number | null;
  delta: number | null;
  bid: number | null;
  ask: number | null;
  openInterest: number | null;
};
export type ChainRow = { strike: number; call: ChainSide | null; put: ChainSide | null };

export type OptionUnderlying = { underlying: string; base: string; expiries: Array<{ expiry: number; contracts: number }> };

/** Underlyings with their live expiries, largest (by contract count) first. */
export function summarizeUnderlyings(contracts: OptionContract[], now = Date.now()): OptionUnderlying[] {
  const by = new Map<string, OptionUnderlying>();
  for (const c of contracts) {
    if (c.expiry <= now) continue;
    const u = by.get(c.underlying) ?? { underlying: c.underlying, base: c.base, expiries: [] };
    const e = u.expiries.find((x) => x.expiry === c.expiry);
    if (e) e.contracts += 1; else u.expiries.push({ expiry: c.expiry, contracts: 1 });
    by.set(c.underlying, u);
  }
  const out = [...by.values()];
  for (const u of out) u.expiries.sort((a, b) => a.expiry - b.expiry);
  return out.sort((a, b) => b.expiries.reduce((n, e) => n + e.contracts, 0) - a.expiries.reduce((n, e) => n + e.contracts, 0));
}

/** One expiry's strikes, call and put side by side, ascending by strike. */
export function buildChain(
  contracts: OptionContract[],
  underlying: string,
  expiry: number,
  marks: Map<string, OptionMark>,
  tickers: Map<string, OptionTicker>,
  oi: Map<string, number>,
): ChainRow[] {
  const rows = new Map<number, ChainRow>();
  for (const c of contracts) {
    if (c.underlying !== underlying || c.expiry !== expiry) continue;
    const m = marks.get(c.symbol), t = tickers.get(c.symbol);
    const side: ChainSide = {
      symbol: c.symbol, status: c.status,
      mark: m?.markPrice ?? null, iv: m?.markIV ?? null, delta: m?.delta ?? null,
      bid: t?.bid ?? null, ask: t?.ask ?? null, openInterest: oi.get(c.symbol) ?? null,
    };
    const row = rows.get(c.strike) ?? { strike: c.strike, call: null, put: null };
    if (c.side === "CALL") row.call = side; else row.put = side;
    rows.set(c.strike, row);
  }
  return [...rows.values()].sort((a, b) => a.strike - b.strike);
}

// ── Mark-price candles ──────────────────────────────────────────────────────

export type MarkCandle = { time: number; open: number; high: number; low: number; close: number };
export const OPTION_INTERVALS = ["15m", "1h", "4h", "1d"] as const;
export type OptionInterval = (typeof OPTION_INTERVALS)[number];
export const OPTION_INTERVAL_MS: Record<OptionInterval, number> = { "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 };

/**
 * Mark-price candles for a listed option, oldest first, from `startTime`
 * (default: listing) up to now, at most `maxBars`. Throws OptionsHttpError
 * with code -1121 when Binance no longer has the symbol (expired).
 */
export async function fetchMarkCandles(symbol: string, interval: OptionInterval | "1h", opts: { startTime?: number; maxBars?: number } = {}): Promise<MarkCandle[]> {
  const maxBars = opts.maxBars ?? 5_000;
  const out: MarkCandle[] = [];
  // Binance treats startTime=0 as "not given" and returns only the latest
  // 1,000 candles; any positive start pages forward from the listing.
  let start = Math.max(1, opts.startTime ?? 1);
  for (;;) {
    const before = out.length;
    const rows = await eapi<Array<[number, string, string, string, string]>>(
      `/eapi/v1/markKlines?symbol=${encodeURIComponent(symbol)}&interval=${interval}&limit=1000&startTime=${start}`);
    for (const r of rows) {
      const time = Math.floor(r[0] / 1000);
      if (out.length && time <= out[out.length - 1].time) continue;
      out.push({ time, open: Number(r[1]), high: Number(r[2]), low: Number(r[3]), close: Number(r[4]) });
    }
    if (rows.length < 1000 || out.length >= maxBars || out.length === before) break;
    start = rows[rows.length - 1][0] + 1;
  }
  return out.slice(-maxBars);
}

/**
 * Settlement (exercise) price of one underlying at one expiry, or null if
 * Binance has not published it yet. Every strike of an expiry settles at the
 * same underlying price, so one row is enough; ITM/OTM follows from strike.
 */
export async function fetchSettlementPrice(underlying: string, expiry: number): Promise<number | null> {
  const rows = await eapi<Array<{ realStrikePrice: string; expiryDate: number }>>(
    `/eapi/v1/exerciseHistory?underlying=${encodeURIComponent(underlying)}&startTime=${expiry - 60_000}&endTime=${expiry + 60_000}&limit=1`);
  const hit = rows.find((r) => r.expiryDate === expiry);
  return hit ? num(hit.realStrikePrice) : null;
}

/** 'ITM' / 'OTM' for an expired contract at its settlement price. */
export function settlementResult(side: OptionSide, strike: number, settlement: number): "ITM" | "OTM" {
  return (side === "CALL" ? settlement > strike : settlement < strike) ? "ITM" : "OTM";
}
