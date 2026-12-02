import type { BarItem } from "../market-data/strategy-bars";
import { customIndicatorsSchema } from "./custom-schema";
import { runCustomIndicators } from "../python/research";
import type { IndicatorSeriesGroup } from "@/app/api/strategies/[id]/indicators/route";
/** Gap markers reset state, so a missing candle never becomes an invented observation. */
export async function customSeries(
  raw: unknown,
  bars: BarItem[],
  timeframeMs: number,
): Promise<IndicatorSeriesGroup[]> {
  const defs = customIndicatorsSchema.parse(raw ?? []);
  if (!defs.length || !bars.length) return [];
  const input: unknown[] = [];
  const indices: number[] = [];
  bars.forEach((b, i) => {
    if (i && (b.time - bars[i - 1].time) * 1000 > timeframeMs) input.push(null);
    indices.push(input.length);
    input.push({ ...b, time: new Date(b.time * 1000).toISOString() });
  });
  const values = await runCustomIndicators(defs, input);
  return defs.map((d) => ({
    nodeId: `custom:${d.id}`,
    indicatorId: d.id,
    name: d.name,
    category: "custom",
    pane: d.pane,
    fields: d.outputs.map((f, i) => ({
      seriesId: `custom:${d.id}:${f}`,
      fieldName: f,
      label: f,
      seriesType: "line" as const,
      color: ["#ea580c", "#0891b2", "#db2777"][i % 3],
      values: indices.map((j) => values[d.id][j][f]),
    })),
  }));
}
