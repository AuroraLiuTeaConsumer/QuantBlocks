import type { CustomIndicator } from "./custom-schema";
import type { IndicatorDefinition, IndicatorNodeConfig } from "./types";
import { indicatorRegistry } from "./registry";
/** Metadata only: user Python never runs in the browser or global registry. */
export function indicatorDefinition(config: IndicatorNodeConfig): IndicatorDefinition | undefined {
  const custom = config.customDefinition;
  if (!custom) return indicatorRegistry.get(config.indicatorId);
  return {
    id: `custom:${custom.id}`, name: custom.name, description: "Custom Python indicator", category: "other",
    inputs: ["close"], outputs: custom.outputs.map(name=>({name,label:name,type:"number"})),
    parameters: Object.entries(custom.params).map(([name,value])=>({name,label:name,type:typeof value === "number" ? "float" : "select",default:value,...(typeof value === "string" ? {options:[value]} : {})})),
    display: {pane:custom.pane},warmupBars:()=>0,createState:()=>({}),
    step:()=>{throw new Error("Custom Python indicator requires server preparation");},
  };
}
export function customNodeData(def:CustomIndicator) {
  return {indicatorId:`custom:${def.id}`,indicatorName:def.name,params:{...def.params},customDefinition:def};
}
export type CustomGraphBatch = {
  values: Record<string,Record<string,Record<string,number|null>>>;
  states: Record<string,Record<string,Record<string,unknown>>>;
};
