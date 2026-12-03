import type { StrategyDraft } from "@/types/ai-builder";
import type { CustomIndicator } from "../indicators/custom-schema";
import { customNodeData } from "../indicators/custom-node";
import { applyPositionSizing, positionSizingSchema } from "./position-sizing";
import { draftToStrategyGraph } from "./draft-to-graph";
/** Resolve source snapshots per request; never mutate the global built-in registry. */
export function draftToCustomGraph(draft:StrategyDraft,definitions:CustomIndicator[]) {
  const resolve=(name:string|undefined)=>definitions.find(d=>name?.toLowerCase()===`custom:${d.id}` || name?.toLowerCase()===d.id || name?.toLowerCase()===d.name.toLowerCase());
  const condition=(c:StrategyDraft["entryConditions"][number])=>({...c,indicator:resolve(c.indicator)?`custom:${resolve(c.indicator)!.id}`:c.indicator,rightIndicator:resolve(c.rightIndicator)?`custom:${resolve(c.rightIndicator)!.id}`:c.rightIndicator});
  const result=draftToStrategyGraph({...draft,entryConditions:draft.entryConditions.map(condition),exitConditions:draft.exitConditions.map(condition),confirmationConditions:draft.confirmationConditions.map(condition)});
  for(const node of result.graph.nodes) {
    if(node.type!=="indicator")continue;
    const def=resolve(node.data.indicatorId);
    if(!def)continue;
    node.data={...customNodeData(def),params:{...def.params,...node.data.params}};
    for(const edge of result.graph.edges.filter(e=>e.source===node.id)) {
      if(def.outputs.length===1 && (!edge.sourceHandle || edge.sourceHandle===def.outputs[0] || edge.sourceHandle==="out"))edge.sourceHandle="out";
      else if(!edge.sourceHandle || edge.sourceHandle==="out")edge.sourceHandle=def.outputs[0];
    }
  }
  if (draft.riskRules?.positionSizing) applyPositionSizing(result.graph, positionSizingSchema.parse(draft.riskRules.positionSizing), definitions);
  return result;
}
