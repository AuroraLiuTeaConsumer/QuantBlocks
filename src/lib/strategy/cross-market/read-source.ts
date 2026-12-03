import path from "node:path";
import { execRunner } from "../../python/run-strategy";
import { graphShape, orderedNodes } from "./graph";

import type { CustomIndicator } from "../../indicators/custom-schema";

export async function readPortfolioSource(code: string, catalog?:CustomIndicator[]) {
  if (!code.includes("build_portfolio")) return null;
  const result = await execRunner(code, 5000, path.resolve("scripts/read_strategy_rules.py"), [
    "portfolio",
  ]);
  const literal = JSON.parse(result);
  const parsed = graphShape.safeParse(literal);
  if (!parsed.success) return null;
  // Zod normally discards unknown fields on stored legacy graphs. A Python
  // conversion must preserve all explicitly supplied literal fields.
  for (const [i, node] of literal.nodes.entries()) {
    if (Object.keys(node).some((key) => !Object.hasOwn(parsed.data.nodes[i], key))) return null;
  }
  for (const [i, edge] of literal.edges.entries()) {
    if (Object.keys(edge).some((key) => !Object.hasOwn(parsed.data.edges[i], key))) return null;
  }
  if(catalog)for(const node of parsed.data.nodes){
    delete node.customDefinition;
    if(node.indicatorId?.startsWith("custom:"))node.customDefinition=catalog.find(d=>"custom:"+d.id===node.indicatorId);
  }
  orderedNodes(parsed.data);
  return parsed.data;
}
