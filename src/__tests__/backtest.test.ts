import { describe, it, expect } from "vitest";
import { runBacktest, DEFAULT_CONFIG } from "../lib/backtest/backtest";
import type { Candle } from "../lib/backtest/backtest";
import { computeMetrics } from "../lib/backtest/metrics";
import {
  runSplitBacktest,
  canSplit,
  splitIndexFor,
  InsufficientSplitDataError,
  DEFAULT_TRAIN_FRACTION,
} from "../lib/backtest/split";
import type { StrategyGraph } from "../lib/strategy/graphTypes";
import { SAMPLE_CANDLES, EXAMPLE_STRATEGY_NODES, EXAMPLE_STRATEGY_EDGES } from "../lib/data/candles";

const exampleGraph: StrategyGraph = {
  nodes: EXAMPLE_STRATEGY_NODES as StrategyGraph["nodes"],
  edges: EXAMPLE_STRATEGY_EDGES as StrategyGraph["edges"],
};

/** close > 105 → open long; close < 95 → close. */
function priceGraph(): StrategyGraph {
  return {
    nodes: [
      { id: "price1", type: "price", data: { field: "close" }, position: { x: 0, y: 0 } },
      { id: "cmp_open", type: "compare", data: { op: ">", rightType: "number", rightValue: 105 }, position: { x: 100, y: 0 } },
      { id: "open1", type: "open_position", data: { side: "long", qtyType: "fixed", qty: 1 }, position: { x: 200, y: 0 } },
      { id: "cmp_close", type: "compare", data: { op: "<", rightType: "number", rightValue: 95 }, position: { x: 100, y: 100 } },
      { id: "close1", type: "close_position", data: {}, position: { x: 200, y: 100 } },
    ],
    edges: [
      { id: "e1", source: "price1", target: "cmp_open", targetHandle: "left" },
      { id: "e2", source: "cmp_open", target: "open1" },
      { id: "e3", source: "price1", target: "cmp_close", targetHandle: "left" },
      { id: "e4", source: "cmp_close", target: "close1" },
    ],
  };
}

function candle(hour: number, open: number, close: number): Candle {
  const time = new Date(Date.UTC(2026, 0, 1, hour)).toISOString();
  return { time, open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close, volume: 10 };
}

/** Deterministic zig-zag that keeps crossing the 95 / 105 thresholds. */
function zigzag(bars: number): Candle[] {
  const out: Candle[] = [];
  let prevClose = 100;
  for (let i = 0; i < bars; i++) {
    const close = 100 + 12 * Math.sin(i / 3);
    out.push(candle(i, prevClose, close));
    prevClose = close;
  }
  return out;
}

describe("backtest engine", () => {
  it("produces at least one trade on sample candles with the RSI strategy", () => {
    const result = runBacktest(exampleGraph, SAMPLE_CANDLES, DEFAULT_CONFIG);
    expect(result.trades.length).toBeGreaterThanOrEqual(1);
    // The first trade should be long (RSI < 30 → open long)
    expect(result.trades[0].side).toBe("long");
  });

  it("is deterministic — running twice yields identical metrics", () => {
    const r1 = runBacktest(exampleGraph, SAMPLE_CANDLES, DEFAULT_CONFIG);
    const r2 = runBacktest(exampleGraph, SAMPLE_CANDLES, DEFAULT_CONFIG);

    expect(r1.metrics).toEqual(r2.metrics);
    expect(r1.trades.length).toBe(r2.trades.length);
    for (let i = 0; i < r1.trades.length; i++) {
      expect(r1.trades[i].entryPrice).toBe(r2.trades[i].entryPrice);
      expect(r1.trades[i].exitPrice).toBe(r2.trades[i].exitPrice);
      expect(r1.trades[i].pnl).toBe(r2.trades[i].pnl);
    }
    expect(r1.equityCurve.length).toBe(r2.equityCurve.length);
  });

  it("equity curve has the same length as candles", () => {
    const result = runBacktest(exampleGraph, SAMPLE_CANDLES, DEFAULT_CONFIG);
    expect(result.equityCurve.length).toBe(SAMPLE_CANDLES.length);
  });

  it("closed trades have non-null exit fields; open legs have null exits", () => {
    const result = runBacktest(exampleGraph, SAMPLE_CANDLES, DEFAULT_CONFIG);
    const closed = result.trades.filter((t) => t.exitPrice !== null);
    expect(closed.length).toBeGreaterThan(0);
    for (const t of closed) {
      expect(t.exitTime).not.toBeNull();
      expect(t.reasonClose).not.toBeNull();
    }
    const open = result.trades.filter((t) => t.exitPrice === null);
    for (const t of open) {
      expect(t.exitTime).toBeNull();
      expect(t.reasonClose).toBeNull();
      expect(t.pnl).toBe(0);
    }
  });

  it("fills at the open of the bar AFTER the signal, never at the signal close", () => {
    // Opens and closes are deliberately disjoint, so an off-by-one-bar fill
    // cannot pass by coincidence.
    const candles: Candle[] = [
      candle(0, 100, 100), // nothing
      candle(1, 101, 106), // close > 105 → queue the entry
      candle(2, 107, 110), // entry fills HERE, at 107
      candle(3, 111, 94),  // close < 95 → queue the exit
      candle(4, 93, 96),   // exit fills HERE, at 93
    ];
    const closes = candles.map((c) => c.close);

    const result = runBacktest(priceGraph(), candles, { ...DEFAULT_CONFIG, feeBps: 0 });

    expect(result.trades.length).toBe(1);
    expect(result.trades[0].entryPrice).toBe(107);
    expect(result.trades[0].exitPrice).toBe(93);
    // The old model filled at the signal bar's own close (106 / 94).
    expect(closes).not.toContain(result.trades[0].entryPrice);
    expect(closes).not.toContain(result.trades[0].exitPrice);
    expect(result.trades[0].pnl).toBeCloseTo(93 - 107, 6);
  });

  it("charges slippage on the fill price so prices and PnL agree", () => {
    const candles: Candle[] = [
      candle(0, 100, 100),
      candle(1, 101, 106),
      candle(2, 200, 210), // entry fills at 200 (+slippage)
      candle(3, 211, 94),
      candle(4, 100, 96),  // exit fills at 100 (−slippage)
    ];

    const clean = runBacktest(priceGraph(), candles, { ...DEFAULT_CONFIG, feeBps: 0, slippageBps: 0 });
    const slipped = runBacktest(priceGraph(), candles, { ...DEFAULT_CONFIG, feeBps: 0, slippageBps: 50 });

    expect(clean.trades[0].entryPrice).toBe(200);
    expect(clean.trades[0].exitPrice).toBe(100);
    // 50 bps each way: buy at 200 * 1.005, sell at 100 * 0.995
    expect(slipped.trades[0].entryPrice).toBeCloseTo(201, 6);
    expect(slipped.trades[0].exitPrice).toBeCloseTo(99.5, 6);
    // PnL must reflect the slipped prices, not the clean ones.
    expect(slipped.trades[0].pnl).toBeCloseTo(99.5 - 201, 4);
    expect(slipped.trades[0].pnl).toBeLessThan(clean.trades[0].pnl);
  });

  it("scores only the post-warmup window", () => {
    const candles = zigzag(120);
    const full = runBacktest(priceGraph(), candles, DEFAULT_CONFIG);
    const warmed = runBacktest(priceGraph(), candles, { ...DEFAULT_CONFIG, warmupBars: 40 });

    // Equity curve and benchmark cover the scored bars only.
    expect(full.equityCurve.length).toBe(120);
    expect(warmed.equityCurve.length).toBe(80);
    expect(warmed.equityCurve[0].time).toBe(candles[40].time);
    // Warmup trades are discarded, not carried in.
    expect(warmed.equityCurve[0].equity).toBeLessThanOrEqual(DEFAULT_CONFIG.initialCapital);
    for (const t of warmed.trades) {
      expect(new Date(t.entryTime).getTime()).toBeGreaterThanOrEqual(
        new Date(candles[40].time).getTime(),
      );
    }
  });

  it("handles SL/TP with worst-case when both hit", () => {
    // Build a graph with open_position + set_risk (tight SL/TP)
    const graph: StrategyGraph = {
      nodes: [
        { id: "rsi-1", type: "rsi", position: { x: 0, y: 0 }, data: { period: 14 } },
        { id: "c30", type: "constant", position: { x: 0, y: 0 }, data: { value: 30 } },
        {
          id: "cmp-buy",
          type: "compare",
          position: { x: 0, y: 0 },
          data: { op: "<", rightType: "series" },
        },
        {
          id: "open-long",
          type: "open_position",
          position: { x: 0, y: 0 },
          data: { side: "long", qtyType: "fixed", qty: 0.01 },
        },
        {
          id: "risk",
          type: "set_risk",
          position: { x: 0, y: 0 },
          data: { slPct: 0.1, tpPct: 0.1 }, // very tight — both may hit in one bar
        },
      ],
      edges: [
        { id: "e1", source: "rsi-1", target: "cmp-buy", targetHandle: "left" },
        { id: "e2", source: "c30", target: "cmp-buy", targetHandle: "right" },
        { id: "e3", source: "cmp-buy", target: "open-long" },
        { id: "e4", source: "cmp-buy", target: "risk" },
      ],
    };

    const result = runBacktest(graph, SAMPLE_CANDLES, DEFAULT_CONFIG);
    // Should still complete without error
    expect(result.metrics).toBeDefined();
    // If a trade was closed due to SL, the reasonClose should mention SL
    for (const t of result.trades) {
      if (t.reasonClose && t.reasonClose.includes("SL")) {
        // Worst-case: SL hit first when both triggered
        expect(t.pnl).toBeLessThanOrEqual(0);
      }
    }
  });

  it("respects initial capital and fee deduction", () => {
    const config = { ...DEFAULT_CONFIG, initialCapital: 50_000, feeBps: 10 };
    const result = runBacktest(exampleGraph, SAMPLE_CANDLES, config);
    // Starting equity should be close to initial capital
    expect(result.equityCurve[0].equity).toBeLessThanOrEqual(config.initialCapital);
    // Net PnL should account for fees (slightly lower than without fees)
    const noFeeResult = runBacktest(exampleGraph, SAMPLE_CANDLES, { ...config, feeBps: 0 });
    expect(result.metrics.netPnl).toBeLessThanOrEqual(noFeeResult.metrics.netPnl);
  });
});

describe("backtest metrics", () => {
  it("keeps Sharpe direction consistent when equity crosses near zero", () => {
    const candles = [
      { time: "2026-01-01T00:00:00.000Z", open: 1, high: 1, low: 1, close: 1, volume: 1 },
      { time: "2026-01-01T01:00:00.000Z", open: 1, high: 1, low: 1, close: 1, volume: 1 },
      { time: "2026-01-01T02:00:00.000Z", open: 1, high: 1, low: 1, close: 1, volume: 1 },
    ];
    const metrics = computeMetrics(
      [],
      100,
      [
        { time: candles[0].time, equity: 100 },
        { time: candles[1].time, equity: 1 },
        { time: candles[2].time, equity: 2 },
      ],
      candles,
      0,
      3_600_000,
    );

    expect(metrics.netPnl).toBe(-98);
    expect(metrics.totalReturnPct).toBe(-98);
    expect(metrics.sharpe).toBeLessThan(0);
    expect(metrics.sortino).toBeLessThan(0);
  });
});

describe("train / test split", () => {
  it("splits into two independent segments that tile the series", () => {
    const candles = zigzag(200);
    const split = runSplitBacktest(priceGraph(), candles, DEFAULT_CONFIG);

    const idx = splitIndexFor(200);
    expect(idx).toBe(140);
    expect(split.splitIndex).toBe(idx);
    expect(split.splitTime).toBe(candles[idx].time);

    // Segments tile the input: 140 + 60 = 200, no overlap in scored bars.
    expect(split.train.barCount).toBe(140);
    expect(split.test.barCount).toBe(60);
    expect(split.train.endTime).toBe(candles[idx - 1].time);
    expect(split.test.startTime).toBe(candles[idx].time);

    // Each segment is scored on its own bars only.
    expect(split.train.result.equityCurve.length).toBe(140);
    expect(split.test.result.equityCurve.length).toBe(60);

    // Both start flat with the full initial capital, so metrics compare.
    expect(split.train.result.equityCurve[0].equity).toBeLessThanOrEqual(
      DEFAULT_CONFIG.initialCapital,
    );
    expect(split.test.result.equityCurve[0].equity).toBeLessThanOrEqual(
      DEFAULT_CONFIG.initialCapital,
    );
  });

  it("primes the test segment with warmup bars taken from train data", () => {
    const candles = zigzag(200);
    const split = runSplitBacktest(priceGraph(), candles, DEFAULT_CONFIG);

    // 140 train bars available, so the full 200-bar warmup clamps to 140.
    expect(split.test.warmupBars).toBe(140);
    expect(split.train.warmupBars).toBe(0);
    // Warmup is primed, not scored: the first scored test bar is the split bar.
    expect(split.test.result.equityCurve[0].time).toBe(candles[split.splitIndex].time);
  });

  it("is deterministic", () => {
    const candles = zigzag(200);
    const a = runSplitBacktest(priceGraph(), candles, DEFAULT_CONFIG);
    const b = runSplitBacktest(priceGraph(), candles, DEFAULT_CONFIG);
    expect(a.train.result.metrics).toEqual(b.train.result.metrics);
    expect(a.test.result.metrics).toEqual(b.test.result.metrics);
  });

  it("refuses to split a series too short for both segments to mean anything", () => {
    expect(canSplit(200)).toBe(true);
    expect(canSplit(SAMPLE_CANDLES.length)).toBe(false); // 60 bars → 18-bar test
    expect(canSplit(20)).toBe(false);

    expect(() => runSplitBacktest(priceGraph(), zigzag(20), DEFAULT_CONFIG)).toThrow(
      InsufficientSplitDataError,
    );
  });

  it("honours a custom train fraction", () => {
    const candles = zigzag(200);
    const split = runSplitBacktest(priceGraph(), candles, DEFAULT_CONFIG, 0.5);
    expect(split.trainFraction).toBe(0.5);
    expect(split.train.barCount).toBe(100);
    expect(split.test.barCount).toBe(100);
    expect(DEFAULT_TRAIN_FRACTION).toBe(0.7);
  });
});
