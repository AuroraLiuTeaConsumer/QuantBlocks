import { TIMEFRAME_MS, isTimeframe, type Candle, type Timeframe } from "../types";
import type { LiveMarket, Quote } from "./types";

export const BINANCE_HTTP = "https://fapi.binance.com";
export const HL_HTTP = "https://api.hyperliquid.xyz/info";
const cooldowns = new Map<string, number>();
export async function jsonRequest(url: string, body?: unknown): Promise<unknown> {
  const host = new URL(url).host;
  const remaining = (cooldowns.get(host) ?? 0) - Date.now();
  if (remaining > 0)
    throw new Error(`Market provider cooling down for ${Math.ceil(remaining / 1000)}s`);
  const res = await fetch(url, {
    signal: AbortSignal.timeout(15_000),
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  if (res.status === 429 || res.status === 418) {
    const header = res.headers.get("retry-after");
    const seconds = header ? Number(header) : NaN;
    const until = Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(header ?? "");
    cooldowns.set(host, Math.max(Date.now() + 60000, Number.isFinite(until) ? until : 0));
  }
  if (!res.ok)
    throw new Error(
      `Market provider HTTP ${res.status}${res.headers.get("retry-after") ? `; retry after ${res.headers.get("retry-after")}s` : ""}`,
    );
  return res.json();
}
type Obj = Record<string, unknown>;
function obj(v: unknown): Obj {
  return v && typeof v === "object" ? (v as Obj) : {};
}
export function finite(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
export function normalizeCandle(
  m: LiveMarket,
  tf: Timeframe,
  raw: unknown,
  now = Date.now(),
): Candle | null {
  let t: unknown,
    o: unknown,
    h: unknown,
    l: unknown,
    c: unknown,
    v: unknown,
    q: unknown,
    n: unknown;
  if (Array.isArray(raw)) {
    [t, o, h, l, c, v, , q, n] = raw;
  } else {
    const r = obj(raw);
    t = r.t;
    o = r.o;
    h = r.h;
    l = r.l;
    c = r.c;
    v = r.v;
    q = r.q;
    n = r.n;
  }
  const values = [t, o, h, l, c, v].map(finite);
  if (values.some((x) => x === null)) return null;
  const [time, open, high, low, close, volume] = values as number[];
  const width = TIMEFRAME_MS[tf];
  if (
    time % width !== 0 ||
    time + width > now ||
    Math.min(open, high, low, close) <= 0 ||
    volume < 0 ||
    high < Math.max(open, close, low) ||
    low > Math.min(open, close, high)
  )
    return null;
  return {
    exchange: m.exchange,
    symbol: m.symbol,
    timeframe: tf,
    openTime: new Date(time),
    closeTime: new Date(time + width),
    open,
    high,
    low,
    close,
    volume,
    quoteVolume: finite(q) ?? 0,
    tradeCount: finite(n),
    closed: true,
  };
}
export function binanceQuote(
  m: LiveMarket,
  ticker: unknown,
  premium: unknown,
  fundingHours: number | null,
): Quote | null {
  const t = obj(ticker),
    p = obj(premium);
  const price = finite(t.c ?? t.lastPrice);
  const observedAt = finite(t.E ?? t.closeTime);
  if (price === null || price <= 0 || observedAt === null) return null;
  return {
    exchange: m.exchange,
    symbol: m.symbol,
    price,
    changePct: finite(t.P ?? t.priceChangePercent),
    quoteVolume: finite(t.q ?? t.quoteVolume),
    fundingRate: finite(p.r ?? p.lastFundingRate),
    fundingIntervalHours: fundingHours,
    priceKind: "last",
    observedAt,
  };
}
export function hyperliquidQuote(m: LiveMarket, context: unknown, now = Date.now()): Quote | null {
  const c = obj(context);
  const mid = finite(c.midPx),
    mark = finite(c.markPx),
    prev = finite(c.prevDayPx);
  const price = mid ?? mark;
  if (price === null || price <= 0) return null;
  return {
    exchange: m.exchange,
    symbol: m.symbol,
    price,
    changePct: prev && prev > 0 ? (price / prev - 1) * 100 : null,
    quoteVolume: finite(c.dayNtlVlm),
    fundingRate: finite(c.funding),
    fundingIntervalHours: 1,
    priceKind: mid !== null ? "mid" : "mark",
    observedAt: now,
  };
}
export async function fetchQuotes(markets: LiveMarket[]): Promise<Quote[]> {
  if (!markets.length) return [];
  if (markets[0].exchange === "binance") {
    const [ticks, premiums, intervals] = await Promise.all([
      jsonRequest(`${BINANCE_HTTP}/fapi/v1/ticker/24hr`),
      jsonRequest(`${BINANCE_HTTP}/fapi/v1/premiumIndex`),
      jsonRequest(`${BINANCE_HTTP}/fapi/v1/fundingInfo`),
    ]);
    if (!Array.isArray(ticks) || !Array.isArray(premiums) || !Array.isArray(intervals))
      throw new Error("Invalid Binance ticker response");
    return markets
      .map((m) => {
        const sym = m.coin + "USDT";
        const interval = intervals.find((r) => obj(r).symbol === sym);
        return binanceQuote(
          m,
          ticks.find((r) => obj(r).symbol === sym),
          premiums.find((r) => obj(r).symbol === sym),
          interval ? finite(obj(interval).fundingIntervalHours) : 8,
        );
      })
      .filter((q): q is Quote => q !== null);
  }
  const raw = await jsonRequest(HL_HTTP, { type: "metaAndAssetCtxs" });
  if (!Array.isArray(raw) || !Array.isArray(obj(raw[0]).universe) || !Array.isArray(raw[1]))
    throw new Error("Invalid Hyperliquid context response");
  const universe = obj(raw[0]).universe as Obj[];
  const contexts = raw[1];
  return markets
    .map((m) => {
      const idx = universe.findIndex((u) => u.name === m.coin && !u.isDelisted);
      return idx < 0 ? null : hyperliquidQuote(m, contexts[idx]);
    })
    .filter((q): q is Quote => q !== null);
}
export async function fetchClosedCandles(
  m: LiveMarket,
  tf: Timeframe,
  from: number,
  to: number,
): Promise<Candle[]> {
  const width = TIMEFRAME_MS[tf];
  const end = Math.min(to, from + 500 * width);
  const raw =
    m.exchange === "binance"
      ? await jsonRequest(
          `${BINANCE_HTTP}/fapi/v1/klines?${new URLSearchParams({ symbol: m.coin + "USDT", interval: tf, startTime: String(from), endTime: String(end - 1), limit: "500" })}`,
        )
      : await jsonRequest(HL_HTTP, {
          type: "candleSnapshot",
          req: { coin: m.coin, interval: tf, startTime: from, endTime: end - 1 },
        });
  if (!Array.isArray(raw)) throw new Error("Invalid candle response");
  return raw
    .map((r) => normalizeCandle(m, tf, r))
    .filter(
      (c): c is Candle => c !== null && c.openTime.getTime() >= from && c.openTime.getTime() < end,
    )
    .sort((a, b) => a.openTime.getTime() - b.openTime.getTime());
}
export function websocketCandle(markets: LiveMarket[], raw: unknown): Candle | null {
  const r = obj(raw);
  const d = obj(r.data ?? r);
  const k = r.channel === "candle" ? d : obj(d.k);
  if (r.channel !== "candle" && k.x !== true) return null;
  if (typeof k.i !== "string" || !isTimeframe(k.i)) return null;
  const m = markets.find((m) =>
    m.exchange === "binance" ? m.coin + "USDT" === k.s : m.coin === k.s,
  );
  return m ? normalizeCandle(m, k.i, k) : null;
}
/** Only a continuous verified prefix can move the durable repair checkpoint. */
export function contiguousEnd(from: number, width: number, timestamps: number[]): number {
  const set = new Set(timestamps);
  let cursor = from;
  while (set.has(cursor)) cursor += width;
  return cursor;
}
