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
    const a = columns.get(parent("a") ?? ""),
      b = columns.get(parent("b") ?? "");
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
    columns.set(
      n.id,
      panel.timeline.map((_, i) => {
        if (n.kind === "market") return panel.series[n.symbol!].bars[i]?.close ?? null;
        if (n.kind === "constant") return n.value!;
        const l = a?.[i],
          r = b?.[i];
        if (n.kind === "target") return l === 1 ? n.value! : 0;
        if (n.kind === "or") return Number(l === 1 || r === 1);
        if (l == null || r == null) return null;
        if (n.kind === "and") return Number(l === 1 && r === 1);
        return Number(
          n.op === "<" ? l < r : n.op === ">=" ? l >= r : n.op === "<=" ? l <= r : l > r,
        );
      }),
    );
  }
  return {
    name: "graph-portfolio",
    warmupBars: 0,
    decide(ctx) {
      if (ctx.index % settings.rebalanceEvery) return null;
      const weights: Record<string, number> = {};
      if (ctx.tradable.length >= settings.minUniverseSize)
        for (const n of targets) {
          if (ctx.tradable.includes(n.symbol!))
            weights[n.symbol!] = columns.get(n.id)![ctx.index] ?? 0;
        }
      const gross = Object.values(weights).reduce((s, v) => s + Math.abs(v), 0);
      if (gross > settings.maxGrossLeverage)
        for (const key in weights) weights[key] *= settings.maxGrossLeverage / gross;
      return { weights };
    },
  };
}
