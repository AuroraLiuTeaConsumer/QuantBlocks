import { createGraphPortfolio } from "./graph-runner";
import type { Panel } from "../../backtest/panel";
import { getCrossMarketStrategy, type CrossMarketStrategyKind } from "./registry";
import { createPythonPortfolio } from "../../python/research";
export async function createPortfolioStrategy(
  kind: CrossMarketStrategyKind,
  panel: Panel,
  params: Record<string, unknown>,
) {
  if(kind==="graph-portfolio")return createGraphPortfolio(panel,params);
  return kind === "python-portfolio"
    ? createPythonPortfolio(panel, params)
    : getCrossMarketStrategy(kind).create(panel, params);
}
