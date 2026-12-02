import type { Panel } from "../../backtest/panel";
import { createPythonPortfolio } from "../../python/research";
import { createGraphPortfolio } from "./graph-runner";
import { graphParams } from "./graph";
import { readPortfolioSource } from "./read-source";
import { getCrossMarketStrategy, type CrossMarketStrategyKind } from "./registry";

export async function resolvePortfolio(
  kind: CrossMarketStrategyKind,
  params: Record<string, unknown>,
) {
  if (kind === "python-portfolio") {
    const graph = await readPortfolioSource(String(params.code));
    if (!graph) return { kind, params };
    params = graphParams.parse({ ...params, graph });
    kind = "graph-portfolio";
  }
  if (kind === "graph-portfolio") {
    const node = graphParams.parse(params).graph.nodes[0];
    if (node.kind === "portfolio" && node.model) {
      return {
        kind: node.model,
        params: getCrossMarketStrategy(node.model).parseParams(node.settings),
      };
    }
  }
  return { kind, params };
}

export async function createPortfolioStrategy(
  kind: CrossMarketStrategyKind,
  panel: Panel,
  raw: Record<string, unknown>,
) {
  const resolved = await resolvePortfolio(kind, raw);
  if (resolved.kind === "graph-portfolio") return createGraphPortfolio(panel, resolved.params);
  if (resolved.kind === "python-portfolio") return createPythonPortfolio(panel, resolved.params);
  return getCrossMarketStrategy(resolved.kind).create(panel, resolved.params);
}
