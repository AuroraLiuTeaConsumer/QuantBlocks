import { z } from "zod";
import type { StrategyGraph } from "../strategy/graphTypes";
import type { CustomIndicator } from "../indicators/custom-schema";
import type { IndicatorNodeConfig } from "../indicators/types";
import { customNodeData, indicatorDefinition } from "../indicators/custom-node";

export const positionSizingSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("fullEquity") }),
  z.object({
    kind: z.literal("stopRisk"),
    riskPct: z.number().positive().max(100),
    stopPct: z.number().positive().lt(100).optional(),
  }),
  z.object({ kind: z.literal("fixed"), qty: z.number().positive() }),
  z.object({ kind: z.literal("percent"), percent: z.number().positive().max(100) }),
  z.object({
    kind: z.literal("indicator"),
    indicator: z.string().min(1),
    params: z.record(z.string(), z.union([z.number(), z.string()])).optional(),
    output: z.string().optional(),
    unit: z.enum(["fraction", "percent"]),
  }),
]);
export type PositionSizing = z.infer<typeof positionSizingSchema>;

// Only replace the sizing input. Trigger and protective-exit wiring stay intact.
export function applyPositionSizing(
  graph: StrategyGraph,
  sizing: PositionSizing,
  catalog: CustomIndicator[],
) {
  const entries = graph.nodes.filter((n) => n.type === "open_position");
  if (!entries.length) throw Error("No opening order to resize.");
  const targets = new Set(entries.map((n) => n.id));
  graph.edges = graph.edges.filter(
    (e) => !(targets.has(e.target) && e.targetHandle === "allocation"),
  );
  const used = new Set([...graph.nodes, ...graph.edges].map((x) => x.id));
  function unique(base: string) {
    let id = base;
    for (let n = 2; used.has(id); n++) id = base + "_" + n;
    used.add(id);
    return id;
  }

  let source: string | undefined, output: string | undefined;
  if (sizing.kind === "indicator") {
    const custom = catalog.find(
      (d) => sizing.indicator === "custom:" + d.id || sizing.indicator === d.id,
    );
    const data: IndicatorNodeConfig = custom
      ? customNodeData(custom)
      : { indicatorId: sizing.indicator.toLowerCase(), params: {} };
    data.params = { ...data.params, ...sizing.params };
    const def = indicatorDefinition(data);
    if (!def) throw Error("Unknown sizing indicator: " + sizing.indicator);
    for (const [name, value] of Object.entries(sizing.params ?? {})) {
      const param = def.parameters.find((p) => p.name === name);
      if (
        !param ||
        (param.type === "select"
          ? typeof value !== "string" ||
            (!custom && param.options && !param.options.includes(value))
          : typeof value !== "number" ||
            (param.type === "integer" && !Number.isInteger(value)) ||
            (param.min != null && value < param.min) ||
            (param.max != null && value > param.max))
      ) {
        throw Error("Invalid sizing indicator parameter: " + name);
      }
    }
    data.params = {
      ...Object.fromEntries(def.parameters.map((p) => [p.name, p.default])),
      ...data.params,
    };
    const field = sizing.output?.trim().toLowerCase();
    const soleOutput =
      def.outputs.length === 1 &&
      (!field || ["out", def.id.toLowerCase(), def.name.toLowerCase()].includes(field));
    output = soleOutput
      ? def.outputs[0].name
      : def.outputs.find((o) => o.name.toLowerCase() === field)?.name;
    if (!def.outputs.some((o) => o.name === output && o.type === "number"))
      throw Error("Choose a declared output for " + def.name);
    if (def.outputs.length === 1) output = "out";
    const existing = graph.nodes.find(
      (n) =>
        n.type === "indicator" &&
        n.data.indicatorId === data.indicatorId &&
        Object.keys({ ...data.params, ...n.data.params }).every(
          (k) => n.data.params[k] === data.params[k],
        ),
    );
    source = existing?.id ?? unique("sizing_indicator");
    if (!existing)
      graph.nodes.push({
        id: source,
        type: "indicator",
        data,
        position: { x: entries[0].position.x - 280, y: entries[0].position.y + 240 },
      });
  }
  for (const entry of entries) {
    const { stagedExit, side } = entry.data;
    if (sizing.kind === "stopRisk" && sizing.stopPct != null) {
      if (stagedExit)
        throw Error(
          "This entry uses an indicator stop. Use its existing stop or explicitly replace the staged exits.",
        );
      const triggers = graph.edges.filter(
        (e) =>
          e.target === entry.id && (!e.targetHandle || ["trigger", "in"].includes(e.targetHandle)),
      );
      if (triggers.length !== 1) throw Error("A percentage stop requires one entry trigger.");
      const trigger = triggers[0];
      const linked = graph.nodes.filter(
        (n) =>
          n.type === "set_risk" &&
          graph.edges.some(
            (e) =>
              e.target === n.id &&
              e.source === trigger.source &&
              e.sourceHandle === trigger.sourceHandle,
          ),
      );
      if (linked.length) {
        for (const n of linked) if (n.type === "set_risk") n.data.slPct = sizing.stopPct;
      } else {
        const id = unique("entry_stop");
        graph.nodes.push({
          id,
          type: "set_risk",
          position: { x: entry.position.x, y: entry.position.y + 160 },
          data: { slPct: sizing.stopPct },
        });
        graph.edges.push({
          ...trigger,
          id: unique("stop_trigger"),
          target: id,
          targetHandle: undefined,
        });
      }
    }
    if (
      sizing.kind === "stopRisk" &&
      !stagedExit &&
      !graph.nodes.some((n) => n.type === "set_risk" && (n.data.slPct ?? 0) > 0)
    )
      throw Error("Specify a protective stop to size the entry by risk.");
    entry.data = {
      side,
      ...(stagedExit && {
        stagedExit: {
          firstFraction: stagedExit.firstFraction,
          moveToBreakeven: stagedExit.moveToBreakeven,
        },
      }),
      ...(sizing.kind === "fixed"
        ? ({ qtyType: "fixed", qty: sizing.qty } as const)
        : sizing.kind === "stopRisk"
          ? ({ qtyType: "stopRisk", riskBudgetPct: sizing.riskPct } as const)
          : ({ qtyType: "fullEquity" } as const)),
      ...(sizing.kind === "indicator" && { allocationUnit: sizing.unit }),
      ...(sizing.kind === "percent" && { equityFraction: sizing.percent / 100 }),
    };
    if (source)
      graph.edges.push({
        id: unique("allocation_" + entry.id),
        source,
        sourceHandle: output,
        target: entry.id,
        targetHandle: "allocation",
      });
  }
  return graph;
}
