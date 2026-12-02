import path from "node:path";
import {
  execRunner,
  pythonEnabled,
  PythonDisabledError,
  PythonStrategyError,
} from "./run-strategy";
import { customIndicatorsSchema, type CustomIndicator } from "../indicators/custom-schema";
import type { Panel } from "../backtest/panel";
import type { CrossMarketStrategy } from "../backtest/cross-market";
import { pythonPortfolioSchema } from "./portfolio-schema";
export async function research(payload: unknown) {
  if (!pythonEnabled()) throw new PythonDisabledError();
  const raw = await execRunner(
    JSON.stringify(payload),
    30000,
    path.join(process.cwd(), "scripts/research_runner.py"),
  );
  const data = JSON.parse(raw);
  if (!data.ok) throw new PythonStrategyError(data.error, data.traceback, data.stdout);
  return data.result;
}
export async function runCustomIndicators(
  indicators: CustomIndicator[],
  bars: unknown[],
): Promise<Record<string, Record<string, number | null>[]>> {
  return research({
    mode: "indicators",
    indicators: customIndicatorsSchema.parse(indicators),
    bars,
  });
}
export async function createPythonPortfolio(
  panel: Panel,
  raw: unknown,
): Promise<CrossMarketStrategy> {
  const p = pythonPortfolioSchema.parse(raw);
  if (panel.symbols.length * panel.timeline.length > 1_000_000)
    throw new Error(
      "Python portfolio window exceeds 1,000,000 market bars. Select fewer markets or shorten the date range.",
    );
  const weights = (await research({
    mode: "portfolio",
    ...p,
    panel: Object.fromEntries(panel.symbols.map((s) => [s, panel.series[s].bars])),
    length: panel.timeline.length,
  })) as (Record<string, number> | null)[];
  if (!Array.isArray(weights) || weights.length !== panel.timeline.length)
    throw new Error("Python portfolio returned misaligned results");
  return {
    name: "python-portfolio",
    warmupBars: p.warmupBars,
    decide(ctx) {
      if (ctx.tradable.length < p.minUniverseSize) return { weights: {} };
      const target = weights[ctx.index];
      return target === null ? null : { weights: target };
    },
  };
}
