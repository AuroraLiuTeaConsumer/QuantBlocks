import { expect, it } from "vitest";
import { requestedLeverage, requestedLeverageMode } from "../lib/ai/leverage";
import { createInitialState, stepSignals } from "../lib/strategy/engine";
import { capTarget } from "../lib/live/planner";

const bar = { timeSec: 1, open: 100, high: 100, low: 100, close: 100 };
it("only recognizes an explicit leverage instruction", () => {
  expect(requestedLeverage("将杠杆设为 2 倍，其他规则不变。")).toBe(2);
  expect(requestedLeverage("Use 3x leverage")).toBe(3);
  for (const text of ["RSI is 2x average", "例如，使用2倍杠杆", "不要使用2倍杠杆", "Use 2x leverage?", "Should I use 5x leverage?", "What if leverage was 3x"]) expect(requestedLeverage(text)).toBeUndefined();
  expect(() => requestedLeverage("使用21倍杠杆")).toThrow();
  expect(() => requestedLeverage("set leverage to 2.5x")).toThrow(/whole number/);
});

it("accepts leverage requests in natural words", () => {
  for (const [text, want] of [
    ["lower leverage to 2", 2], ["set leverage 10", 10], ["Leverage 4x please", 4], ["5x leverage", 5],
    ["reduce the leverage from 5x to 2x", 2], ["Can you set the leverage to 3?", 3], ["Change entry to RSI < 30 and use 4x leverage.", 4],
    ["杠杆改成3倍", 3], ["把杠杆从5倍降到2倍", 2], ["能不能用5倍杠杆？", 5],
  ] as const) expect(requestedLeverage(text), text).toBe(want);
  // A bare multiplier counts when the AI also read it as leverage.
  expect(requestedLeverage("use 5x", 5)).toBe(5);
  expect(requestedLeverage("use 5x")).toBeUndefined();
  expect(requestedLeverage("volume above 2x average", null)).toBeUndefined();
  expect(requestedLeverage("volume above 2x average", 3)).toBeUndefined();
});

it.each(["long","short"] as const)("uses margin and liquidates a %s at the maintenance boundary", side => {
  const opts = { accountRules:{ leverage:2 } };
  const state = createInitialState(10_000);
  state.pendingActions = [{ type:"OPEN", side, qtyType:"fullEquity", sourceNodeId:"entry" }];
  const entered = stepSignals(bar,state,[],opts).state;
  expect(entered.position?.qty).toBe(200);
  expect(entered.account).toMatchObject({equity:10000,initialMargin:10000,availableMargin:0,maintenanceMargin:100});
  const closed = stepSignals({...bar,timeSec:2,low:40,high:160},entered,[],opts);
  const event = closed.events[0];
  if (event.kind !== "CLOSED") throw Error("Expected liquidation");
  expect(event.reason).toBe("liquidation");
  expect(closed.state.equity).toBeCloseTo(0.005 * 200 * event.exitPrice, 3);
  expect(closed.state.liquidatedAt).toBe(2);
  expect(closed.state.pendingActions).toEqual([]);
  state.pendingActions = [{type:"OPEN",side,qty:201,sourceNodeId:"entry"}];
  expect(stepSignals(bar,state,[],opts).state.position).toBeNull();
  state.pendingActions = [{type:"OPEN",side,qty:200,sourceNodeId:"entry"}];
  expect(stepSignals(bar,state,[]).state.position).toBeNull();
});

it("honors a nearer stop and liquidates a gap ahead of queued orders", () => {
  const state = createInitialState(10000);
  state.position = {side:"long",qty:200,entryPrice:100,entryTimeSec:0,slPrice:90,tpPrice:null};
  const opt = {accountRules:{leverage:2}};
  expect(stepSignals({...bar,low:40},state,[],opt).events[0]).toMatchObject({reason:"stopLoss",exitPrice:90});
  state.pendingActions=[{type:"CLOSE",reason:"signal",exitPrice:0}];
  const gap = stepSignals({...bar,open:40,low:40},state,[],opt);
  expect(gap.events[0]).toMatchObject({reason:"liquidation",exitPrice:40});
  expect(gap.state.equity).toBe(-2000);
});

it("requires both live and strategy authorization for leverage", () => {
  const limits = {maxLeverage:3,maxNotionalUsd:100000,maxSlippageBps:0,hardStopPct:null};
  const target = {qty:300,note:null};
  expect(capTarget(target,100,10000,limits).qty).toBe(100);
  expect(capTarget(target,100,10000,{...limits,strategyLeverage:2}).qty).toBe(200);
});

it("chooses the lowest affordable multiplier anew at each fill and keeps it while open", () => {
  const options = {accountRules: {leverageMode: "auto" as const, leverage: 5}};
  const initial = createInitialState(100);
  const open = {type: "OPEN", side: "long", qty: 3, sourceNodeId: "entry"} as const;
  initial.pendingActions = [open];
  const first = stepSignals(bar, initial, [], options).state;
  expect(first.position).toMatchObject({qty: 3, autoLeverage: 3});
  expect(first.account?.initialMargin).toBe(100);
  const higher = {...bar, open: 120, high: 120, low: 120, close: 120};
  const marked = stepSignals(higher, JSON.parse(JSON.stringify(first)), [], options).state;
  expect(marked.account).toMatchObject({leverage: 3, initialMargin: 120});
  marked.pendingActions = [{type: "CLOSE", reason: "signal", exitPrice: 0}];
  const closed = stepSignals(higher, marked, [], options).state;
  closed.pendingActions = [open];
  const next = stepSignals(bar, closed, [], options).state;
  expect(next.position).toMatchObject({qty: 3, autoLeverage: 2});
});

it("reserves execution costs before choosing a multiplier and skips unaffordable fixed orders", () => {
  const initial = createInitialState(100);
  initial.pendingActions = [{type: "OPEN", side: "short", qty: 2, sourceNodeId: "entry"}];
  for (const cap of [undefined, 2, 3]) {
    const result = stepSignals(bar, initial, [], {feeBps: 1, accountRules: {leverageMode: "auto", leverage: cap}});
    if (cap === 3) expect(result.state.position).toMatchObject({qty: 2, autoLeverage: 3});
    else {
      expect(result.state.position).toBeNull();
      expect(result.rejectedEntries).toHaveLength(1);
    }
  }
});

it("accepts an explicit per-order cap without inferring permission from an example", () => {
  const instruction = "启用逐单自动配杠杆，最高杠杆 6 倍，如果超过上限就跳过这单。";
  expect(requestedLeverageMode(instruction)).toBe("auto");
  expect(requestedLeverage(instruction)).toBe(6);
  expect(requestedLeverageMode("例如，启用逐单自动配杠杆")).toBeUndefined();
  expect(requestedLeverage("例如，最高杠杆 6 倍")).toBeUndefined();
});
