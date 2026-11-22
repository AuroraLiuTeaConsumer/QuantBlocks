import { describe, it, expect } from "vitest";
import { isExcludedBase, baseOf, expectedBars } from "../lib/market-data/universe";
import { toUnified, toRawSymbol } from "../lib/market-data/providers/binance-archive";

describe("universe exclusions", () => {
  it("drops stablecoins and fiat pairs", () => {
    for (const base of ["USDC", "FDUSD", "TUSD", "DAI", "EUR", "GBP"]) {
      expect(isExcludedBase(base)).toBe(true);
    }
  });

  it("drops leveraged and inverse tokens", () => {
    for (const base of ["BTCUP", "ETHDOWN", "BTC3L", "ETH3S", "SUSHIBULL", "LINKBEAR"]) {
      expect(isExcludedBase(base)).toBe(true);
    }
  });

  it("keeps ordinary tickers, including ones that merely end in those letters", () => {
    // The guard is that the stem left after stripping the suffix is itself a
    // plausible ticker — "BEAR" and "UP" are coins, not leveraged tokens.
    for (const base of [
      "BTC", "ETH", "SOL", "DOGE", "1000PEPE", "BTCDOM", "XMR", "JELLYJELLY",
      "FARTCOIN", "BEAR", "1000SATS", "PAXG", "TRX",
    ]) {
      expect(isExcludedBase(base), base).toBe(false);
    }
  });

  it("honours the caller's extra exclusions", () => {
    expect(isExcludedBase("SOL", new Set(["SOL"]))).toBe(true);
    expect(isExcludedBase("SOL", new Set(["ETH"]))).toBe(false);
  });
});

describe("symbol helpers", () => {
  it("reads the base from a unified symbol", () => {
    expect(baseOf("BTC/USDT:USDT")).toBe("BTC");
    expect(baseOf("1000PEPE/USDT:USDT")).toBe("1000PEPE");
  });

  it("round-trips a raw Binance symbol through the unified form", () => {
    const parsed = toUnified("FTTUSDT");
    expect(parsed).toEqual({
      raw: "FTTUSDT",
      unified: "FTT/USDT:USDT",
      base: "FTT",
      quote: "USDT",
    });
    expect(toRawSymbol("FTT/USDT:USDT")).toBe("FTTUSDT");
  });

  it("round-trips a base that itself contains a quote-like suffix", () => {
    // '1000BONKUSDC' must split on the trailing quote, not the first match.
    expect(toUnified("1000BONKUSDC")?.base).toBe("1000BONK");
    expect(toRawSymbol("1000BONK/USDC:USDC")).toBe("1000BONKUSDC");
  });

  it("rejects a name with no recognisable quote", () => {
    expect(toUnified("SOMETHING")).toBeNull();
  });

  it("counts the bars a window should contain", () => {
    const start = new Date("2026-01-01T00:00:00Z");
    const end = new Date("2026-01-11T00:00:00Z");
    expect(expectedBars(start, end, "1d")).toBe(10);
    expect(expectedBars(start, end, "1h")).toBe(240);
    expect(expectedBars(end, start, "1d")).toBe(0);
  });
});
