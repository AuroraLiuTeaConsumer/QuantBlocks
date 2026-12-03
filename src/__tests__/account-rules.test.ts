import { it, expect } from "vitest";
import { stepSignals, createInitialState, type Action } from "../lib/strategy/engine";
import { runSignalBacktest, DEFAULT_CONFIG } from "../lib/backtest/backtest";
import { accountDecision, accountSnapshot } from "../lib/strategy/account-rules";

const bar = (timeSec: number, open: number, low = open, high = open, close = open) => ({
  timeSec,
  open,
  low,
  high,
  close,
  volume: 1,
});
const buy: Action = { type: "OPEN", side: "long", qty: 20, sourceNodeId: "entry" };
it.each([
  ["long", 95],
  ["short", 105],
] as const)("freezes % of account equity for a %s position", (side, price) => {
  const opts = { accountRules: { entryRiskPct: 1 } };
  const first = stepSignals(bar(1, 100), createInitialState(10000), [{ ...buy, side }], opts);
  const second = stepSignals(bar(2, 100, 90, 110), first.state, [], opts);
  expect(second.events.at(-1)).toMatchObject({
    kind: "CLOSED",
    exitPrice: price,
    pnl: -100,
    sourceNodeId: "entry-equity-stop",
  });
});
it("fills a gap through an equity stop at the open", () => {
  const opts = { accountRules: { entryRiskPct: 1 } };
  let s = stepSignals(bar(1, 100), createInitialState(10000), [buy], opts).state;
  s = stepSignals(bar(2, 100), s, [], opts).state;
  expect(stepSignals(bar(3, 80), s, [], opts).events[0]).toMatchObject({
    exitPrice: 80,
    pnl: -400,
  });
});
it("uses net equity after entry fees for drawdown and keeps the halt after resume", () => {
  const opts = { accountRules: { maxDrawdownPct: 1 }, feeBps: 100 };
  let s = stepSignals(bar(1, 100), createInitialState(10000), [buy], opts).state;
  s = stepSignals(bar(2, 100, 96, 100, 96), s, [buy], opts).state;
  expect(s.account).toMatchObject({
    equity: 9900,
    balance: 9980,
    unrealizedPnl: -80,
    drawdownPct: 1,
  });
  expect(s.accountHalted).toBe(true);
  const resumed = stepSignals(bar(3, 94), JSON.parse(JSON.stringify(s)), [buy], opts);
  expect(resumed.events[0]).toMatchObject({ kind: "CLOSED", exitPrice: 94 });
  expect(resumed.state.pendingActions).toEqual([]);
});
it("evaluates an account-gated Python order against that simulation's own ledger", () => {
  const candles = [1, 2, 3].map((i) => ({
    ...bar(i, 100),
    time: new Date(i * 60000).toISOString(),
  }));
  const signals = [
    [{ ...buy, whenAccount: { field: "balance" as const, op: ">" as const, value: 5000 } }],
    [],
    [],
  ];
  for (const [initialCapital, count] of [
    [1000, 0],
    [10000, 1],
  ])
    expect(
      runSignalBacktest(signals, candles, { ...DEFAULT_CONFIG, initialCapital }).trades,
    ).toHaveLength(count);
});
it("accounts for open P&L separately from balance and allows exposure filters", () => {
  const snapshot = accountSnapshot(10000, 10800, 1000, 3000, 11000);
  expect(snapshot).toMatchObject({
    balance: 9800,
    realizedPnl: -200,
    unrealizedPnl: 1000,
    grossExposure: 3000,
  });
  expect(
    accountDecision(
      { conditions: [{ field: "grossExposure", op: "<", value: 3000, effect: "allowEntry" }] },
      snapshot,
    ),
  ).toBe("blockEntry");
});
