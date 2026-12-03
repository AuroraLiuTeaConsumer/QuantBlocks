import type { StrategyGraph } from "../strategy/graphTypes";
import type { CustomGraphBatch } from "./custom-node";
import { customIndicatorSchema } from "./custom-schema";
import { research } from "../python/research";
import type { Candle } from "../backtest/backtest";
/** Runs each custom node once per closed bar; keys use time, never sliced-array indexes. */
export async function prepareCustomGraph(graph:StrategyGraph,bars:Candle[],initialStates:Record<string,unknown>={},timeframeMs?:number,previousMs?:number, finalStateOnly=false):Promise<CustomGraphBatch> {
  const nodes=graph.nodes.filter(n=>n.type === "indicator" && n.data.customDefinition);
  const result:CustomGraphBatch={values:{},states:{}};
  if(!nodes.length || !bars.length)return result;
  const definitions=nodes.map((n,i)=>{const d=n.data as {customDefinition:unknown;params:Record<string,number|string>};const definition=customIndicatorSchema.parse(d.customDefinition);return {...definition,id:`node_${i}`,params:{...definition.params,...d.params}};});
  const states=Object.fromEntries(nodes.map((n,i)=>[`node_${i}`,initialStates[n.id] ?? {}]));
  const inputs:(Candle|null)[]=[];const indices:number[]=[];
  bars.forEach((b,i)=>{const before=i ? new Date(bars[i-1].time).getTime() : previousMs;
    if(timeframeMs && before !== undefined && Number.isFinite(before) && new Date(b.time).getTime()-before > timeframeMs)inputs.push(null);
    indices.push(inputs.length);inputs.push(b);
  });
  const output=await research({mode:"graph",finalStateOnly,indicators:definitions,states,bars:inputs}) as Record<string,{values:Record<string,number|null>[];states:Record<string,unknown>[]} >;
  nodes.forEach((n,i)=>{
    const rows=output[`node_${i}`];
    if(!rows || rows.values.length!==inputs.length || rows.states.length!==(finalStateOnly ? 1 : inputs.length))throw new Error("Custom indicator results are not aligned to candles");
    result.values[n.id]=Object.fromEntries(bars.map((b,j)=>[String(new Date(b.time).getTime()/1000),rows.values[indices[j]]]));
    result.states[n.id]=finalStateOnly ? { [Date.parse(bars[bars.length-1].time)/1000]: rows.states[0] } : Object.fromEntries(bars.map((b,j)=>[String(new Date(b.time).getTime()/1000),rows.states[indices[j]]]));
  });
  return result;
}
