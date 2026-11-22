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
