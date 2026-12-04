import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/market-data/live/adapters", () => ({
  BINANCE_HTTP: "https://fapi.test",
  jsonRequest: vi.fn(),
}));

import { jsonRequest } from "@/lib/market-data/live/adapters";
import { _resetBinanceFuturesCache, assertTradableInstrument, binanceFutures, MarketNotTradableError } from "@/lib/market-data/binance-futures";
import { instrumentForSymbol, resolveInstrument } from "@/lib/market-data/types";

const mocked = vi.mocked(jsonRequest);

function listing() {
  mocked.mockImplementation(async (url: string) => {
    if (url.endsWith("/exchangeInfo")) {
      return {
        symbols: [
          { symbol: "BTCUSDT", status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDT", baseAsset: "BTC" },
          { symbol: "PEPEUSDT", status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDT", baseAsset: "PEPE" },
          { symbol: "XAUUSDT", status: "TRADING", contractType: "TRADIFI_PERPETUAL", quoteAsset: "USDT", baseAsset: "XAU" },
          { symbol: "OMGUSDT", status: "SETTLING", contractType: "PERPETUAL", quoteAsset: "USDT", baseAsset: "OMG" },
          { symbol: "BTCUSDT_261225", status: "TRADING", contractType: "CURRENT_QUARTER", quoteAsset: "USDT", baseAsset: "BTC" },
          { symbol: "ETHUSDC", status: "TRADING", contractType: "PERPETUAL", quoteAsset: "USDC", baseAsset: "ETH" },
        ],
      };
    }
    return [
      { symbol: "BTCUSDT", lastPrice: "50000", priceChangePercent: "-1.5", quoteVolume: "3e10" },
      { symbol: "PEPEUSDT", lastPrice: "0.00001", priceChangePercent: "4", quoteVolume: "5e8" },
    ];
  });
}

describe("instrument ids", () => {
  it("keeps the fixed map and resolves any Binance <BASE>-PERP", () => {
    expect(resolveInstrument("BTC-PERP")).toEqual({ exchange: "binance", symbol: "BTC/USDT:USDT" });
    expect(resolveInstrument("SOL-PERP-BYBIT")?.exchange).toBe("bybit");
    expect(resolveInstrument("PEPE-PERP")).toEqual({ exchange: "binance", symbol: "PEPE/USDT:USDT" });
    expect(resolveInstrument("1000SHIB-PERP")).toEqual({ exchange: "binance", symbol: "1000SHIB/USDT:USDT" });
    expect(resolveInstrument("pepe-perp")).toBeNull();
    expect(resolveInstrument("nonsense")).toBeNull();
    expect(resolveInstrument("FOO-PERP-OKX")).toBeNull();
  });

  it("maps venue symbols back to instruments", () => {
    expect(instrumentForSymbol("binance", "BTC/USDT:USDT")).toBe("BTC-PERP");
    expect(instrumentForSymbol("binance", "PEPE/USDT:USDT")).toBe("PEPE-PERP");
    expect(instrumentForSymbol("binance", "PEPE/USDC:USDC")).toBeNull();
  });
});

describe("Binance futures listing", () => {
  beforeEach(() => { _resetBinanceFuturesCache(); mocked.mockReset(); });
  afterEach(() => _resetBinanceFuturesCache());

  it("lists USDT perpetuals (crypto and TradFi) by volume", async () => {
    listing();
    const list = await binanceFutures();
    expect(list.map((m) => m.instrument)).toEqual(["BTC-PERP", "PEPE-PERP", "XAU-PERP", "OMG-PERP"]);
    expect(list.find((m) => m.base === "XAU")?.tradfi).toBe(true);
    expect(list.find((m) => m.base === "OMG")?.tradable).toBe(false);
    expect(list[0].lastPrice).toBe(50000);
  });

  it("accepts trading markets and rejects unknown, unlisted and non-trading ones", async () => {
    listing();
    await expect(assertTradableInstrument("PEPE-PERP")).resolves.toBeUndefined();
    await expect(assertTradableInstrument("SOL-PERP-BYBIT")).resolves.toBeUndefined();
    await expect(assertTradableInstrument("FAKECOIN-PERP")).rejects.toThrow(/not a Binance USD-M perpetual/);
    await expect(assertTradableInstrument("OMG-PERP")).rejects.toThrow(/status SETTLING/);
    await expect(assertTradableInstrument("nonsense")).rejects.toBeInstanceOf(MarketNotTradableError);
  });

  it("reports a failed listing fetch instead of treating the market as tradable", async () => {
    mocked.mockRejectedValue(new Error("ECONNRESET"));
    await expect(assertTradableInstrument("PEPE-PERP")).rejects.toThrow(/Could not confirm PEPE-PERP.*ECONNRESET/);
  });
});
