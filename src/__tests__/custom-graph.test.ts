import { afterEach, describe, expect, it, vi } from "vitest";
import { applyPositionSizing } from "../lib/ai/position-sizing";
import { customNodeData } from "../lib/indicators/custom-node";
import { ruleSignals } from "../lib/python/rule-signals";
import { prepareCustomGraph } from "../lib/indicators/prepare-graph";
import { compileGraph, createInitialState, step } from "../lib/strategy/engine";
import { runBacktest } from "../lib/backtest/backtest";
import { validateGraph } from "../lib/strategy/validator";
import { draftToCustomGraph } from "../lib/ai/custom-graph";
import { graphToStrategyDraft } from "../lib/ai/graph-to-draft";
import { EMPTY_DRAFT } from "../lib/ai/ai-builder-state";
import type { CustomIndicator } from "../lib/indicators/custom-schema";
import type { StrategyGraph } from "../lib/strategy/graphTypes";
const definition:CustomIndicator={id:"counter",name:"Counting indicator",pane:"separate",params:{increment:1},outputs:["value","double"],code:'def update(bar,state,params):\n n=state.get("n",0)+params["increment"]\n return {"value":n,"double":n*2},{"n":n}'};
const graph:StrategyGraph={nodes:[
{id:"custom",type:"indicator",position:{x:0,y:0},data:customNodeData(definition)},
{id:"compare",type:"compare",position:{x:200,y:0},data:{op:">",rightType:"number",rightValue:3}},
{id:"open",type:"open_position",position:{x:400,y:0},data:{side:"long",qtyType:"fixed",qty:1}},
{id:"close",type:"close_position",position:{x:400,y:200},data:{}}
],edges:[{id:"a",source:"custom",sourceHandle:"double",target:"compare",targetHandle:"left"},{id:"b",source:"compare",target:"open",targetHandle:"in"},{id:"c",source:"compare",target:"close",targetHandle:"in"}]};
const candles=Array.from({length:5},(_,i)=>({time:new Date(Date.UTC(2026,0,i+1)).toISOString(),open:100+i,high:101+i,low:99+i,close:100+i,volume:10}));
const bar=(i:number)=>({...candles[i],timeSec:new Date(candles[i].time).getTime()/1000});
afterEach(()=>vi.unstubAllEnvs());
describe("custom indicator graph execution",()=>{
 it("uses a separate named indicator output on the signal close in both execution paths", async () => {
   vi.stubEnv("QUANTBLOCKS_ENABLE_PYTHON", "1");
   const sized = applyPositionSizing(structuredClone(graph), {
     kind: "indicator", indicator: "custom:counter", output: "double", unit: "percent", params: { increment: 2 },
   }, [definition]);
   expect(validateGraph(sized).valid).toBe(true);
   const { actions } = await ruleSignals(sized, candles);
   expect(actions[1]).toContainEqual(expect.objectContaining({ type: "OPEN", equityFraction: 0.08 }));
   const snapshots = await prepareCustomGraph(sized, candles);
   const run = runBacktest(sized, candles, { initialCapital: 10_000, feeBps: 0, slippageBps: 0, customIndicators: snapshots });
   expect(run.trades[0].qty * candles[2].open).toBeCloseTo(800, 8);
   const missing = applyPositionSizing(structuredClone(graph), { kind: "indicator", indicator: "rsi", params: {period:14}, unit:"percent" }, []);
   expect((await ruleSignals(missing, candles)).actions.flat().some(a => a.type === "OPEN")).toBe(false);
   expect(() => applyPositionSizing(structuredClone(graph), { kind: "indicator", indicator:"custom:counter", output:"missing", unit:"fraction" }, [definition])).toThrow();
 });
 it("validates output ports and rejects missing snapshots",()=>{expect(validateGraph(graph).valid).toBe(true);const wrong=structuredClone(graph);wrong.edges[0].sourceHandle="invented";expect(validateGraph(wrong).valid).toBe(false);const missing=structuredClone(graph);if(missing.nodes[0].type==="indicator")delete missing.nodes[0].data.customDefinition;expect(validateGraph(missing).valid).toBe(false);});
 it("executes named outputs and persists state across serialized batches",async()=>{
   vi.stubEnv("QUANTBLOCKS_ENABLE_PYTHON","1");const compiled=compileGraph(graph);if(!compiled.ok)throw new Error("compile");
   compiled.value.customIndicators=await prepareCustomGraph(graph,candles.slice(0,2));let state=createInitialState(10000);
   for(let i=0;i<2;i++)state=step(compiled.value,bar(i),state).state;
   expect(state.nodeValues["custom:double"]).toBe(4);expect(state.pendingActions?.some(a=>a.type==="OPEN")).toBe(true);
   state=JSON.parse(JSON.stringify(state));compiled.value.customIndicators=await prepareCustomGraph(graph,candles.slice(2),state.indicators.generic);
   for(let i=2;i<5;i++)state=step(compiled.value,bar(i),state).state;
   expect(state.nodeValues["custom:double"]).toBe(10);expect(state.indicators.generic.custom).toEqual({n:5});
   const all=await prepareCustomGraph(graph,candles);expect(all.values.custom[String(bar(4).timeSec)]).toEqual({value:5,double:10});
   expect(()=>runBacktest(graph,candles,{initialCapital:10000,feeBps:5,slippageBps:10,customIndicators:all})).not.toThrow();
 });
 it("carries only the final custom state across batches and resets it on a gap", async () => {
   vi.stubEnv("QUANTBLOCKS_ENABLE_PYTHON","1");
   const bars = Array.from({length: 1027}, (_, i) => ({
     ...candles[0], time: new Date(Date.UTC(2025, 0, 1) + (i + Number(i >= 1025)) * 60_000).toISOString(),
   }));
   const compact = await prepareCustomGraph(graph, bars, {}, 60_000, undefined, true);
   expect(Object.values(compact.states.custom)).toEqual([{n: 2}]);
   const signals = await ruleSignals(graph, bars, 60_000);
   expect(signals.rows.slice(-4).map(row => row.custom)).toEqual([1024, 1025, 1, 2]);
   expect(signals.indicators.generic.custom).toEqual({n: 2});
 });
 it("resets after a missing candle and errors without Python preparation",async()=>{
   vi.stubEnv("QUANTBLOCKS_ENABLE_PYTHON","1");const result=await prepareCustomGraph(graph,[candles[2]],{custom:{n:20}},86400000,new Date(candles[0].time).getTime());expect(result.values.custom[String(bar(2).timeSec)].value).toBe(1);
   expect(()=>runBacktest(graph,candles)).toThrow("not been prepared");
 });
 it("AI conversion embeds snapshots, respects defaults and round-trips custom IDs",()=>{
   const draft={...EMPTY_DRAFT,symbol:"BTCUSDT",timeframe:"1d",direction:"long" as const,entryConditions:[{type:"indicator_threshold" as const,description:"custom above 3",indicator:"CUSTOM:COUNTER",indicatorOutput:"double",comparator:">" as const,threshold:3}],riskRules:{stopLoss:{type:"pct" as const,value:2}}};
   const built=draftToCustomGraph(draft,[definition]).graph;expect(validateGraph(built).valid).toBe(true);const node=built.nodes.find(n=>n.type==="indicator")!;expect(node.data).toMatchObject({params:{increment:1},customDefinition:definition});expect((node.data as {params:object}).params).not.toHaveProperty("period");
   const round=draftToCustomGraph(graphToStrategyDraft(built),[definition]).graph;expect(round.nodes.some(n=>n.type==="indicator" && n.data.customDefinition?.id==="counter")).toBe(true);
 });
});
