import { expect, it } from "vitest";
import { requestedLeverage } from "../lib/ai/leverage";
import { createInitialState, stepSignals } from "../lib/strategy/engine";
import { capTarget } from "../lib/live/planner";

const bar = { timeSec: 1, open: 100, high: 100, low: 100, close: 100 };
it("only recognizes an explicit leverage instruction", () => {
  expect(requestedLeverage("将杠杆设为 2 倍，其他规则不变。")).toBe(2);
  expect(requestedLeverage("Use 3x leverage")).toBe(3);
  for (const text of ["RSI is 2x average", "例如，使用2倍杠杆", "不要使用2倍杠杆", "Use 2x leverage?", "set leverage to 2.5x"]) expect(requestedLeverage(text)).toBeUndefined();
  expect(() => requestedLeverage("使用21倍杠杆")).toThrow();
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
