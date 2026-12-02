import { pythonLiteral } from "../python-source";
import type { MarketGraph } from "./graph";

export function portfolioSource(graph: MarketGraph) {
  const lines = ["def build_portfolio(qb):"];
  for (const { id, kind, x, y, ...data } of graph.nodes) {
    const args = [id, data, { x, y }].map(pythonLiteral);
    lines.push(`    qb.${kind}(${args.join(", ")})`);
  }
  for (const edge of graph.edges) lines.push(`    qb.connect(${pythonLiteral(edge)})`);
  if (lines.length === 1) lines.push("    pass");
  return lines.join("\n") + "\n";
}

export const opaquePortfolioMessage =
  "This Python portfolio cannot be represented as a graph. Your source is preserved.";
