import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/market-data/options-store", () => ({
  startRun: vi.fn(async () => undefined),
  finishRun: vi.fn(async () => undefined),
  upsertContracts: vi.fn(async () => undefined),
  insertMarks: vi.fn(async (_ts: Date, marks: unknown[]) => marks.length),
  insertMarkCandles: vi.fn(async (_s: string, _tf: string, c: unknown[]) => c.length),
  latestCandleTimes: vi.fn(async () => new Map([["BTC-261225-85000-C", 1796400000]])),
  unsettledExpired: vi.fn(async () => [
    { symbol: "BTC-261203-50000-C", underlying: "BTCUSDT", side: "CALL", strike: 50000, expiry: new Date(1796284800000) },
    { symbol: "BTC-261203-60000-C", underlying: "BTCUSDT", side: "CALL", strike: 60000, expiry: new Date(1796284800000) },
  ]),
  setSettlement: vi.fn(async () => undefined),
}));

import * as store from "@/lib/market-data/options-store";
import {
  _resetOptionsClient, buildChain, fetchMarkCandles, isOptionSymbol, optionUnsupportedMessage, parseOptionSymbol,
  settlementResult, summarizeUnderlyings, type OptionContract,
} from "@/lib/market-data/binance-options";
import { recordOptionsOnce } from "@/lib/market-data/options-recorder";
import { _resetBinanceFuturesCache, assertTradableInstrument } from "@/lib/market-data/binance-futures";

const H = 3_600_000;
const contract = (symbol: string, expiry: number, extra: Partial<OptionContract> = {}): OptionContract => {
  const p = parseOptionSymbol(symbol)!;
  return { symbol, underlying: `${p.base}USDT`, base: p.base, side: p.side, strike: p.strike, expiry, unit: 1, status: "TRADING", minQty: 0.01, ...extra };
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "x-mbx-used-weight-1m": "10" } });

describe("option symbols", () => {
  it("parses Binance option symbols and rejects perpetual ids", () => {
    expect(parseOptionSymbol("BTC-261225-85000-C")).toEqual({ base: "BTC", expiryDate: "2026-12-25", strike: 85000, side: "CALL" });
    expect(parseOptionSymbol("DOGE-261211-0.25-P")?.strike).toBe(0.25);
    expect(isOptionSymbol("BTC-PERP")).toBe(false);
    expect(isOptionSymbol("BTC-261225-85000-X")).toBe(false);
    expect(optionUnsupportedMessage("BTC-261225-85000-C")).toMatch(/Markets → Options.*perpetual futures/);
  });

  it("refuses options as a strategy market with the options message", async () => {
    _resetBinanceFuturesCache();
    await expect(assertTradableInstrument("ETH-261225-3000-P")).rejects.toThrow(/is a Binance option/);
  });
});

describe("chains", () => {
  const now = Date.UTC(2026, 11, 4);
  const e1 = now + 20 * H, e2 = now + 7 * 24 * H;
  const contracts = [
    contract("BTC-261205-50000-C", e1), contract("BTC-261205-50000-P", e1), contract("BTC-261205-52000-C", e1),
    contract("BTC-261211-50000-C", e2), contract("ETH-261205-3000-C", e1), contract("BTC-261203-50000-C", now - H),
  ];

  it("lists live expiries per underlying, largest underlying first", () => {
    const u = summarizeUnderlyings(contracts, now);
    expect(u.map((x) => x.base)).toEqual(["BTC", "ETH"]);
    expect(u[0].expiries).toEqual([{ expiry: e1, contracts: 3 }, { expiry: e2, contracts: 1 }]);
  });

  it("pairs calls and puts by strike with marks, quotes and open interest", () => {
    const marks = new Map([["BTC-261205-50000-C", { symbol: "BTC-261205-50000-C", markPrice: 120, markIV: 0.6, bidIV: null, askIV: null, delta: 0.45, gamma: null, theta: null, vega: null }]]);
    const tickers = new Map([["BTC-261205-50000-C", { symbol: "BTC-261205-50000-C", bid: 110, ask: 130, last: null, volume: null, changePct: null }]]);
    const rows = buildChain(contracts, "BTCUSDT", e1, marks, tickers, new Map([["BTC-261205-50000-P", 3]]));
    expect(rows.map((r) => r.strike)).toEqual([50000, 52000]);
    expect(rows[0].call).toMatchObject({ mark: 120, iv: 0.6, delta: 0.45, bid: 110, ask: 130 });
    expect(rows[0].put).toMatchObject({ mark: null, openInterest: 3 });
    expect(rows[1].put).toBeNull();
  });

  it("settles calls and puts against the settlement price", () => {
    expect(settlementResult("CALL", 50000, 51000)).toBe("ITM");
    expect(settlementResult("PUT", 50000, 51000)).toBe("OTM");
  });
});

describe("mark candles", () => {
  beforeEach(() => _resetOptionsClient());
  afterEach(() => vi.unstubAllGlobals());

  it("pages forward from listing (never startTime=0, which Binance treats as latest-only)", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      const start = Number(new URL(url).searchParams.get("startTime"));
      const first = start <= 1 ? 1_000 * H : Math.ceil(start / H) * H;
      const n = urls.length === 1 ? 1000 : 3;
      return json(Array.from({ length: n }, (_, i) => [first + i * H, "1", "2", "0.5", "1.5"]));
    }));
    const candles = await fetchMarkCandles("BTC-261225-85000-C", "1h");
    expect(new URL(urls[0]).searchParams.get("startTime")).toBe("1");
    expect(candles).toHaveLength(1003);
    expect(candles[1].time - candles[0].time).toBe(3600);
  });

  it("reports an expired symbol with Binance's code", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ code: -1121, msg: "The symbol is either in PENDING_TRADING status or does not exist." }, 400)));
    await expect(fetchMarkCandles("BTC-261203-50000-C", "1h")).rejects.toMatchObject({ code: -1121 });
  });
});

describe("recorder", () => {
  beforeEach(() => _resetOptionsClient());
  afterEach(() => vi.unstubAllGlobals());

  it("records contracts, marks, candles since the last stored one and settlements; counts failures", async () => {
    const now = new Date(Date.UTC(2026, 11, 4, 18, 7));
    const candleStarts: Record<string, string | null> = {};
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const u = new URL(url);
      switch (u.pathname) {
        case "/eapi/v1/exchangeInfo":
          return json({
            optionContracts: [{ baseAsset: "BTC", underlying: "BTCUSDT" }],
            optionSymbols: ["BTC-261225-85000-C", "BTC-261225-85000-P", "BTC-261211-90000-C"].map((symbol) => ({
              symbol, underlying: "BTCUSDT", side: symbol.endsWith("C") ? "CALL" : "PUT", strikePrice: symbol.split("-")[2],
              expiryDate: Date.UTC(2026, 11, Number(symbol.split("-")[1].slice(4)), 8), unit: 1, status: "TRADING", minQty: "0.01",
            })),
          });
        case "/eapi/v1/mark":
          return json([{ symbol: "BTC-261225-85000-C", markPrice: "35", markIV: "0.9", delta: "0.01" }]);
        case "/eapi/v1/index":
          return json({ indexPrice: "50000" });
        case "/eapi/v1/markKlines": {
          const s = u.searchParams.get("symbol")!;
          candleStarts[s] = u.searchParams.get("startTime");
          if (s === "BTC-261211-90000-C") return json({ code: -1000, msg: "boom" }, 500);
          return json([[1796400000000, "1", "1", "1", "1"], [1796403600000, "1", "1", "1", "1"]]);
        }
        case "/eapi/v1/exerciseHistory":
          return json([{ realStrikePrice: "56245.079", expiryDate: 1796284800000 }]);
      }
      throw new Error(`unexpected ${url}`);
    }));
    const stats = await recordOptionsOnce({ now: () => now });
    expect(stats).toMatchObject({ contracts: 3, marks: 1, candles: 4, settled: 2 });
    expect(stats.failed).toEqual([{ symbol: "BTC-261211-90000-C", error: "Binance options HTTP 500: boom" }]);
    // Resumes from the last stored candle; new contracts start from listing.
    expect(candleStarts["BTC-261225-85000-C"]).toBe("1796400000000");
    expect(candleStarts["BTC-261225-85000-P"]).toBe("1");
    expect(vi.mocked(store.insertMarks).mock.calls[0][0]).toEqual(new Date(Date.UTC(2026, 11, 4, 18)));
    expect(vi.mocked(store.setSettlement).mock.calls).toEqual([
      ["BTC-261203-50000-C", 56245.079, "ITM"],
      ["BTC-261203-60000-C", 56245.079, "OTM"],
    ]);
    expect(vi.mocked(store.finishRun).mock.calls.at(-1)?.[1].error).toMatch(/1 contracts failed: BTC-261211-90000-C/);
  });
});
