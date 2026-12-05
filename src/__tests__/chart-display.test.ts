import { describe, expect, it } from "vitest";
import {
  computeDisplay, displayCatalog, displayName, heikinAshi, normalizeParams, parsePrefs, DEFAULT_PREFS, catalogEntry,
} from "@/lib/chart/display-indicators";
import { tradeAt, tradeLevels, tradeMarks, type AnnotatedTrade } from "@/lib/chart/trade-annotations";
import { buildMarkers, levelLanes } from "@/lib/chart/trade-markers";

type BarItem = { time: number; open: number; high: number; low: number; close: number; volume?: number };

const H = 3600;
const bars: BarItem[] = Array.from({ length: 30 }, (_, i) => ({
  time: 1_796_000_000 + i * H, open: 100 + i, high: 102 + i, low: 99 + i, close: i % 2 ? 101 + i : 99 + i, volume: 10 + i,
}));
const iso = (sec: number) => new Date(sec * 1000).toISOString();

describe("display indicators", () => {
  it("lists Volume first, then every registry indicator", () => {
    const ids = displayCatalog().map((e) => e.id);
    expect(ids[0]).toBe("volume");
    expect(ids).toEqual(expect.arrayContaining(["sma", "ema", "rsi", "macd", "bollinger", "atr"]));
  });

  it("colours volume by candle direction and averages it", () => {
    const r = computeDisplay({ key: "v", id: "volume", params: { ma: 5 } }, bars)!;
    const [vol, ma] = r.series;
    expect(vol.data).toHaveLength(30);
    expect(vol.data[0].color).not.toBe(vol.data[1].color); // down then up
    expect(ma.data).toHaveLength(26);
    expect(ma.data[0]).toEqual({ time: bars[4].time, value: (10 + 11 + 12 + 13 + 14) / 5 });
  });

  it("computes registry indicators with the engine's step functions", () => {
    const r = computeDisplay({ key: "s", id: "sma", params: { period: 3, field: "close" } }, bars)!;
    expect(r.pane).toBe("overlay");
    const s = r.series[0].data;
    expect(s[0].time).toBe(bars[2].time);
    expect(s[0].value).toBeCloseTo((bars[0].close + bars[1].close + bars[2].close) / 3);
    expect(displayName({ key: "s", id: "sma", params: { period: 3, field: "close" } })).toBe("SMA (period 3)");
  });

  it("keeps stored preferences valid", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("{bad")).toEqual(DEFAULT_PREFS);
    const p = parsePrefs(JSON.stringify({ indicators: [{ key: "a", id: "rsi", params: { period: 9999 } }, { key: "b", id: "nope", params: {} }], chartType: "weird" }));
    expect(p.indicators).toEqual([{ key: "a", id: "rsi", params: { period: catalogEntry("rsi")!.parameters[0].max } }]);
    expect(p.chartType).toBe("candles");
    expect(normalizeParams(catalogEntry("sma")!, { period: "7.6", field: "nope" })).toEqual({ period: 8, field: "close" });
  });

  it("derives Heikin Ashi candles", () => {
    const ha = heikinAshi(bars.slice(0, 2));
    const b0 = bars[0], b1 = bars[1];
    expect(ha[0].close).toBeCloseTo((b0.open + b0.high + b0.low + b0.close) / 4);
    expect(ha[1].open).toBeCloseTo((ha[0].open + ha[0].close) / 2);
    expect(ha[1].high).toBeGreaterThanOrEqual(Math.max(ha[1].open, ha[1].close));
  });
});

describe("trade annotations", () => {
  const plain: AnnotatedTrade = {
    side: "long", entryTime: iso(bars[2].time), exitTime: iso(bars[6].time + 600), entryPrice: 101, exitPrice: 95, pnl: -12.5,
    details: { v: 1, entry: {}, exit: { kind: "stopLoss" }, notional: 1000, fees: 1, grossPnl: -11.5, slPrice: 95, tpPrice: 110 },
  };
  const staged: AnnotatedTrade = {
    side: "short", entryTime: iso(bars[10].time), exitTime: iso(bars[16].time), entryPrice: 120, exitPrice: 112, pnl: 30,
    details: {
      v: 1, entry: {}, exit: { kind: "takeProfit" }, notional: 1000, fees: 1, grossPnl: 31,
      staged: { stop: 125, first: 115, final: 108, firstFraction: 0.5, moveToBreakeven: true }, exitSlPrice: 120,
      fills: [
        { time: iso(bars[12].time), price: 115, qty: 1, pnl: 10, kind: "takeProfit" },
        { time: iso(bars[16].time), price: 108, qty: 1, pnl: 20, kind: "takeProfit" },
      ],
    },
  };

  it("labels entries and exits by what closed them", () => {
    expect(tradeMarks(plain).map((m) => [m.role, m.short])).toEqual([["entry", "Long"], ["exit", "SL"]]);
    expect(tradeMarks(plain)[0].full).toBe("Long @ 101");
    expect(tradeMarks(plain)[1].full).toBe("SL @ 95 · −$12.50");
    expect(tradeMarks(staged).map((m) => m.short)).toEqual(["Short", "TP1", "TP2"]);
  });

  it("spans stop and targets over the time each was in force", () => {
    expect(tradeLevels(plain).map((l) => [l.label, l.price, l.to])).toEqual([
      ["Entry", 101, plain.exitTime], ["SL", 95, plain.exitTime], ["TP", 110, plain.exitTime],
    ]);
    const first = iso(bars[12].time);
    expect(tradeLevels(staged).map((l) => [l.label, l.price, l.from, l.to])).toEqual([
      ["Entry", 120, staged.entryTime, staged.exitTime],
      ["SL", 125, staged.entryTime, first],
      ["SL (moved)", 120, first, staged.exitTime],
      ["TP1", 115, staged.entryTime, first],
      ["TP2", 108, staged.entryTime, staged.exitTime],
    ]);
  });

  it("finds the trade a located entry or fill belongs to", () => {
    expect(tradeAt([plain, staged], staged.entryTime, "Entry")).toBe(staged);
    expect(tradeAt([plain, staged], iso(bars[12].time), "Exit")).toBe(staged);
    expect(tradeAt([plain, staged], iso(bars[12].time), "Entry")).toBeUndefined();
  });

  it("draws markers on the candle containing each fill, full labels for the selected trade", () => {
    const trades = [plain, staged].map((t) => ({ ...t, side: t.side as "long" | "short" }));
    const m = buildMarkers(trades, bars, H, { selected: trades[1] });
    expect(m.map((x) => [x.time, x.text])).toEqual([
      [bars[2].time, "Long"], [bars[6].time, "SL"],
      [bars[10].time, "Short @ 120"], [bars[12].time, "TP1 @ 115 · +$10.00"], [bars[16].time, "TP2 @ 108 · +$20.00"],
    ]);
    // Short entry above the candle pointing down; its exits below pointing up.
    expect(m[2]).toMatchObject({ position: "aboveBar", shape: "arrowDown" });
    expect(m[3]).toMatchObject({ position: "belowBar", shape: "arrowUp" });
    expect(buildMarkers(trades, bars, H, { labels: false })[0].text).toBeUndefined();
  });

  it("packs level segments into lanes that never join neighbouring trades", () => {
    const a = { ...plain, side: "long" as const };
    // Enters on the candle the first trade exits on: must not share its line.
    const b = { ...plain, side: "long" as const, entryTime: iso(bars[6].time), exitTime: iso(bars[9].time) };
    const c = { ...plain, side: "long" as const, entryTime: iso(bars[20].time), exitTime: iso(bars[22].time) };
    const lanes = levelLanes([a, b, c], bars, H, "sl");
    expect(lanes).toHaveLength(2);
    expect(lanes[0]).toEqual([
      { time: bars[2].time, value: 95 }, { time: bars[6].time, value: 95 },
      { time: bars[7].time }, // gap
      { time: bars[20].time, value: 95 }, { time: bars[22].time, value: 95 },
    ]);
    expect(lanes[1]).toEqual([{ time: bars[6].time, value: 95 }, { time: bars[9].time, value: 95 }]);
  });
});
