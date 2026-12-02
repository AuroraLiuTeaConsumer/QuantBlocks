import { describe, it, expect } from "vitest";
import {
  binanceQuote,
  hyperliquidQuote,
  normalizeCandle,
  contiguousEnd,
  websocketCandle,
} from "../lib/market-data/live/adapters";
import { configuredMarkets } from "../lib/market-data/live/types";
import { intersectMarkets } from "../lib/market-data/live/discovery";
import { contiguousBars } from "../lib/market-data/live/ordered-bars";
const b = {
  exchange: "binance" as const,
  symbol: "BTC/USDT:USDT",
  coin: "BTC",
  instrument: "BTC-PERP",
};
const h = { ...b, exchange: "hyperliquid" as const, instrument: "BTC-PERP-HL" };
describe("real market adapters", () => {
  it("maps REST ticker values without mixing percentage and decimal funding units", () => {
    expect(
      binanceQuote(
        b,
        { lastPrice: "100", priceChangePercent: "2.5", quoteVolume: "1200", closeTime: 123 },
        { lastFundingRate: "0.0001" },
        4,
      ),
    ).toMatchObject({
      price: 100,
      changePct: 2.5,
      quoteVolume: 1200,
      fundingRate: 0.0001,
      fundingIntervalHours: 4,
      observedAt: 123,
    });
  });
  it("uses HL mid prices and distinguishes an hourly rate", () => {
    expect(
      hyperliquidQuote(
        h,
        { midPx: "110", markPx: "111", prevDayPx: "100", dayNtlVlm: "42", funding: "-0.0001" },
        123,
      ),
    ).toMatchObject({
      price: 110,
      priceKind: "mid",
      changePct: 10.000000000000009,
      fundingIntervalHours: 1,
    });
    expect(hyperliquidQuote(h, { markPx: "111", prevDayPx: "0" }, 123)).toMatchObject({
      priceKind: "mark",
      changePct: null,
    });
  });
  it("rejects invalid quote prices", () => {
    expect(binanceQuote(b, { lastPrice: "NaN", closeTime: 1 }, {}, 8)).toBeNull();
    expect(hyperliquidQuote(h, { midPx: "0" })).toBeNull();
  });
  it("never persists a partial candle and rejects malformed OHLCV", () => {
    const row = [60000, "100", "110", "90", "105", "42", 119999, "4200", 10];
    expect(normalizeCandle(b, "1m", row, 119999)).toBeNull();
    expect(normalizeCandle(b, "1m", row, 120000)).toMatchObject({
      open: 100,
      close: 105,
      volume: 42,
      quoteVolume: 4200,
      closed: true,
    });
    expect(normalizeCandle(b, "1m", [60000, 100, 90, 110, 105, 42], 120000)).toBeNull();
  });
  it("ignores non-final Binance websocket updates", () => {
    const k = {
      s: "BTCUSDT",
      i: "1m",
      t: 60000,
      o: "100",
      h: "110",
      l: "90",
      c: "105",
      v: "42",
      x: false,
    };
    expect(websocketCandle([b], { data: { k } })).toBeNull();
    expect(websocketCandle([b], { k: { ...k, x: true } })?.volume).toBe(42);
    expect(websocketCandle([b], { data: { k: { ...k, x: true } } })?.volume).toBe(42);
  });
  it("does not advance recovery past a missing candle or duplicate", () => {
    expect(contiguousEnd(60000, 60000, [60000, 60000, 180000])).toBe(120000);
    expect(contiguousEnd(60000, 60000, [180000, 60000, 120000])).toBe(240000);
    expect(contiguousEnd(60000, 60000, [])).toBe(60000);
  });
  it("worker drains stored bars in order instead of jumping to a realtime notification", () => {
    const bars = [120000, 240000].map((t) => ({ openTime: new Date(t) }));
    expect(contiguousBars(bars, new Date(60000), 60000).map((b) => +b.openTime)).toEqual([120000]);
    expect(contiguousBars(bars, new Date(0), 60000)).toEqual([]);
  });
  it("discovers only active stored coins, preserving exchange-specific strategy links", () => {
    expect(
      intersectMarkets(
        "hyperliquid",
        ["BTC/USDT:USDT", "OLD/USDT:USDT", "BTC/USDT:USDT"],
        new Set(["BTC"]),
      ),
    ).toEqual([h]);
    expect(configuredMarkets({}).length).toBe(9);
  });
});
