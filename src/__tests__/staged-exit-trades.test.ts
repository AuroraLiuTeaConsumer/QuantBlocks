import { describe, expect, it } from "vitest";
import { runSignalBacktest, DEFAULT_CONFIG } from "../lib/backtest/backtest";
import type { Action } from "../lib/strategy/engine/types";

const prices: Array<[number, number, number, number]> = [
  // open, high, low, close
  [100, 100, 100, 100], // signal
  [100, 101, 99, 100], // entry fills at open
  [101, 106, 102, 104], // first target 105 hit: half closes (stays above the breakeven stop)
  [104, 111, 103, 109], // final target 110 hit: rest closes
  [109, 109, 109, 109],
];
const candles = prices.map(([open, high, low, close], i) => ({
  time: new Date(Date.UTC(2026, 0, 1, i)).toISOString(), open, high, low, close, volume: 10,
}));
const open: Action = { type: "OPEN", side: "long", qty: 2, sourceNodeId: "entry",
  stagedExit: { stop: 95, first: 105, final: 110, firstFraction: 0.5, moveToBreakeven: true } };

describe("staged exits", () => {
  const result = runSignalBacktest([[open], [], [], [], []], candles, DEFAULT_CONFIG);

  it("records one trade per position, with each target as a fill", () => {
    expect(result.trades).toHaveLength(1);
    const [t] = result.trades;
    expect(t.qty).toBe(2);
    expect(t.details?.fills?.map((f) => f.qty)).toEqual([1, 1]);
    expect(t.details?.fills?.map((f) => f.kind)).toEqual(["takeProfit", "takeProfit"]);
    const [a, b] = t.details!.fills!;
    expect(t.exitPrice).toBeCloseTo((a.price + b.price) / 2, 8);
    expect(t.exitTime).toBe(b.time);
    expect(t.pnl).toBeCloseTo(a.pnl + b.pnl, 8);
    expect(t.details?.partial).toBe(true);
  });

  it("counts the position once in trade metrics", () => {
    expect(result.metrics.numberOfTrades).toBe(1);
    expect(result.metrics.winRate).toBe(1);
    expect(result.trades[0].pnl).toBeCloseTo(result.metrics.netPnl, 6);
  });

  it("keeps the remainder's breakeven stop as one trade when it is hit", () => {
    const back = candles.map((c, i) => (i === 3 ? { ...c, high: 104, low: 99, close: 99.5 } : c));
    const r = runSignalBacktest([[open], [], [], [], []], back, DEFAULT_CONFIG);
    expect(r.trades).toHaveLength(1);
    expect(r.trades[0].details?.fills?.map((f) => f.kind)).toEqual(["takeProfit", "stopLoss"]);
    expect(r.trades[0].details?.exit.kind).toBe("stopLoss");
    expect(r.metrics.numberOfTrades).toBe(1);
  });
});
