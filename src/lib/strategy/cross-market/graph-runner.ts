import path from "node:path";
import { execRunner } from "../../python/run-strategy";
import type { Panel } from "../../backtest/panel";
import type { CrossMarketStrategy } from "../../backtest/cross-market";
import { indicatorDefinition } from "../../indicators/custom-node";
import { runCustomIndicators } from "../../python/research";
import { graphParams, orderedNodes } from "./graph";

export async function createGraphPortfolio(
  panel: Panel,
  raw: unknown,
): Promise<CrossMarketStrategy> {
  const { graph, ...settings } = graphParams.parse(raw);
  const nodes = orderedNodes(graph);
  const columns = new Map<string, (number | null)[]>();
  const targets = nodes.filter((n) => n.kind === "target");
  for (const n of nodes) {
    if (n.symbol && !panel.series[n.symbol]) throw Error("Market missing from panel: " + n.symbol);
    const parent = (port: string) =>
      graph.edges.find((e) => e.to === n.id && e.port === port)?.from;

    if (n.kind === "indicator") {
      const market = nodes.find((m) => m.id === parent("a"))!;
      const bars = panel.series[market.symbol!].bars;
      const def = indicatorDefinition({ ...n, indicatorId: n.indicatorId! })!;
      const params = {
        ...Object.fromEntries(def.parameters.map((p) => [p.name, p.default])),
        ...n.params,
      };
      if (n.customDefinition) {
        const custom = { ...n.customDefinition, params };
        const rows = await runCustomIndicators([custom], bars);
        columns.set(
          n.id,
          rows[custom.id].map((row) => row[n.field!]),
        );
      } else {
        let state = def.createState(params);
        columns.set(
          n.id,
          bars.map((bar) => {
            if (!bar) {
              state = def.createState(params);
              return null;
            }
            const step = def.step({
              state,
              params,
              bar: { ...bar, timeSec: Date.parse(bar.time) / 1000 },
            });
            state = step.nextState;
            return step.outputs[n.field!];
          }),
        );
      }
      continue;
    }
    if (n.kind === "market")
      columns.set(
        n.id,
        panel.series[n.symbol!].bars.map((bar) => bar?.close ?? null),
      );
  }
  const program = nodes.map((node) => ({
    id: node.id,
    kind: node.kind,
    value: node.value,
    symbol: node.symbol,
    op: node.op,
    ...Object.fromEntries(
      graph.edges.filter((edge) => edge.to === node.id).map((edge) => [edge.port, edge.from]),
    ),
  }));
  const output = await execRunner(
    JSON.stringify({
      program,
      length: panel.timeline.length,
      sources: Object.fromEntries(columns),
    }),
    30000,
    path.resolve("scripts/portfolio_targets.py"),
  );
  const targetWeights: Record<string, number[]> = JSON.parse(output);
  return {
    name: "graph-portfolio",
    warmupBars: settings.warmupBars,
    decide(ctx) {
      if (ctx.index % settings.rebalanceEvery) return null;
      const weights: Record<string, number> = {};
      if (ctx.tradable.length >= settings.minUniverseSize)
        for (const n of targets) {
          if (ctx.tradable.includes(n.symbol!))
            weights[n.symbol!] = Math.max(
              -settings.maxWeightPerAsset,
              Math.min(settings.maxWeightPerAsset, targetWeights[n.symbol!][ctx.index]),
            );
        }
      const gross = Object.values(weights).reduce((s, v) => s + Math.abs(v), 0);
      if (gross > settings.maxGrossLeverage)
        for (const key in weights) weights[key] *= settings.maxGrossLeverage / gross;
      return { weights };
    },
  };
}
