import { describe, expect, it } from "vitest";
import { compileGraph, createInitialState, step, stepSignals } from "../lib/strategy/engine";
import type { StrategyGraph } from "../lib/strategy/graphTypes";
import { runSignalBacktest, DEFAULT_CONFIG } from "../lib/backtest/backtest";
import { encodeCandleMsg, decodeCandleMsg } from "../lib/redis/channels";

it("evaluates shared cross inputs independently of node order", () => {
  for (const reversed of [false, true]) {
    const crosses: StrategyGraph["nodes"] = [
      { id: "up", type: "cross", data: { direction: "crossUp" }, position: { x: 0, y: 0 } },
      { id: "down", type: "cross", data: { direction: "crossDown" }, position: { x: 0, y: 0 } },
    ];
    const graph: StrategyGraph = {
      nodes: [
        { id: "price", type: "price", data: { field: "close" }, position: { x: 0, y: 0 } },
        { id: "level", type: "constant", data: { value: 100 }, position: { x: 0, y: 0 } },
        ...(reversed ? crosses.reverse() : crosses),
      ],
      edges: crosses.flatMap(({ id }) => [
        { id: `${id}a`, source: "price", target: id, targetHandle: "a" },
        { id: `${id}b`, source: "level", target: id, targetHandle: "b" },
      ]),
    };
    const compiled = compileGraph(graph);
    if (!compiled.ok) throw new Error("Invalid test graph");
    let state = createInitialState();
    for (const [i, close] of [99, 101, 99].entries()) {
      state = step(compiled.value, { timeSec: i, open: close, high: close, low: close, close }, state).state;
      expect(state.nodeValues.up).toBe(i === 1);
      expect(state.nodeValues.down).toBe(i === 2);
    }
  }
});

describe("gap stops", () => {
  it.each([
    { side: "long" as const, stop: 95, open: 80, expected: 79.92 },
    { side: "short" as const, stop: 105, open: 120, expected: 120.12 },
  ])("fills $side beyond the stop with adverse slippage", ({ side, stop, open, expected }) => {
    const state = createInitialState();
    state.position = { side, qty: 1, entryPrice: 100, entryTimeSec: 0, slPrice: stop, tpPrice: null };
    const result = stepSignals({ timeSec: 1, open, high: open + 5, low: open - 5, close: open }, state, [], { slippageBps: 10 });
    expect(result.events[0]).toMatchObject({ kind: "CLOSED", reason: "stopLoss" });
    const event = result.events[0];
    if (event.kind === "CLOSED") expect(event.exitPrice).toBeCloseTo(expected);
    expect(result.state.position).toBeNull();
  });
});

it.each([false, true])("counts both entry and exit fees (explicit close: %s)", (explicitClose) => {
  const candles = [100, 100, 100.06].map((price, i) => ({
    time: new Date(Date.UTC(2026, 0, 1, i)).toISOString(),
    open: price, high: price, low: price, close: price, volume: 10,
  }));
  const result = runSignalBacktest([
    [{ type: "OPEN", side: "long", qty: 1, sourceNodeId: "test" }],
    explicitClose ? [{ type: "CLOSE", reason: "signal", sourceNodeId: "test", exitPrice: 0 }] : [],
    [],
  ], candles, DEFAULT_CONFIG);
  expect(result.trades[0].pnl).toBeCloseTo(-0.04);
  expect(result.metrics.netPnl).toBeCloseTo(-0.04);
  expect(result.metrics.winRate).toBe(0);
  expect(result.metrics.avgLoss).toBeCloseTo(-0.04);
  expect(result.metrics.profitFactor).toBe(0);
});

it("transports volume and rejects messages that would silently zero it", () => {
  const message = { exchange: "binance", symbol: "BTC/USDT:USDT", timeframe: "1h", openTime: 1, open: 100, high: 101, low: 99, close: 100, volume: 42 };
  expect(decodeCandleMsg(encodeCandleMsg(message))?.volume).toBe(42);
  expect(decodeCandleMsg(JSON.stringify({ ...message, v: 1, volume: undefined }))).toBeNull();
});

describe("unleveraged fills", () => {
  const bar = { timeSec: 1, open: 60_000, high: 60_000, low: 60_000, close: 60_000 };
  it.each(["long", "short"] as const)("checks the fill price and preserves affordable %s quantities", side => {
    for (const [qty, expected] of [[1, null], [0.05, 0.05], [1 / 6, null]] as const) {
      const state = createInitialState(10_000);
      state.pendingActions = [{ type: "OPEN", side, qty, sourceNodeId: "test" }];
      const result = stepSignals(bar, state, [], { feeBps: 5, slippageBps: 10 });
      expect(result.state.position?.qty ?? null).toBe(expected);
      expect(result.events).toHaveLength(expected === null ? 0 : 1);
    }
  });
  it.each(["long", "short"] as const)("sizes a full-equity %s at the next open after costs", side => {
    const state = createInitialState(10_000);
    state.realizedPnl = 1_000;
    state.accountCosts = 200;
    state.pendingActions = [{ type: "OPEN", side, qtyType: "fullEquity", sourceNodeId: "test" }];
    const result = stepSignals(bar, state, [], { feeBps: 5, slippageBps: 10 });
    const fill = bar.open * (side === "long" ? 1.001 : 0.999);
    const unitCost = bar.open + Math.abs(fill - bar.open) + fill * 0.0005;
    const qty = result.state.position!.qty;
    expect(qty * unitCost).toBeCloseTo(10_800, 8);
    expect(qty * unitCost).toBeLessThanOrEqual(10_800 + 1e-10);
  });
  it.each(["long", "short"] as const)("sizes a %s using 5% of equity against a 10% stop", side => {
    const candle = { timeSec: 1, open: 100, high: 100, low: 100, close: 100 };
    for (const feeBps of [0, 5]) {
      const opts = { feeBps, slippageBps: feeBps ? 2 : 0 };
      const state = createInitialState(10_000);
      state.pendingActions = [
        { type: "SET_RISK", slPct: 10, sourceNodeId: "stop" },
        { type: "OPEN", side, qtyType: "stopRisk", riskBudgetPct: 5, sourceNodeId: "entry" },
      ];
      const opened = stepSignals(candle, state, [], opts).state;
      const position = opened.position!;
      if (!feeBps) expect(position.qty * position.entryPrice).toBeCloseTo(5000, 8);
      else expect(position.qty * position.entryPrice).toBeLessThan(5000);
      const exit = stepSignals({ ...candle, timeSec: 2, low: 85, high: 115 }, opened, [], opts).state;
      expect(exit.position).toBeNull();
      expect(exit.equity - (exit.accountCosts ?? 0)).toBeCloseTo(9500, 3);
    }
  });

  it("recomputes risk from settled equity and caps exposure when the stop is narrow", () => {
    const state = createInitialState(10_000);
    state.realizedPnl = -2_000;
    state.pendingActions = [{ type: "OPEN", side: "long", qtyType: "stopRisk", riskBudgetPct: 5, sourceNodeId: "entry" }];
    expect(stepSignals(bar, state, []).state.position).toBeNull();
    state.risk.slPct = 10;
    expect(stepSignals(bar, state, []).state.position!.qty * bar.open).toBeCloseTo(4000, 8);
    state.risk.slPct = 1;
    expect(stepSignals(bar, state, []).state.position!.qty * bar.open).toBeCloseTo(8000, 8);
  });
  it("checks stop-distance sizing after calculating the requested amount", () => {
    const state = createInitialState(10_000);
    state.pendingActions = [{ type: "OPEN", side: "long", qty: 1, sourceNodeId: "test",
      stagedExit: { stop: 59999, first: 60100, final: 60200, firstFraction: 0.5, moveToBreakeven: false, riskCash: 50 } }];
    expect(stepSignals(bar, state, []).state.position).toBeNull();
  });
});
