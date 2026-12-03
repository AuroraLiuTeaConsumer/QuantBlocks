import { z } from "zod";
import { customNodeData } from "../indicators/custom-node";
import type { CustomIndicator } from "../indicators/custom-schema";
import type { StrategyGraph } from "../strategy/graphTypes";

const leg = z
  .object({ signal: z.string(), stop: z.string(), first: z.string(), final: z.string() })
  .strict();
export const stagedEntrySchema = z
  .object({
    indicator: z.string(),
    long: leg.optional(),
    short: leg.optional(),
    firstFraction: z.number().gt(0).lt(1),
    moveToBreakeven: z.boolean(),
    sizing: z.union([
      z.object({ kind: z.literal("fullEquity") }).strict(),
      z.object({ kind: z.enum(["fixed", "riskCash", "riskPct"]), value: z.number().positive() }).strict(),
    ]).default({ kind: "fullEquity" }),
  })
  .strict();

export function stagedEntryGraph(
  plan: z.infer<typeof stagedEntrySchema>,
  catalog: CustomIndicator[],
): StrategyGraph {
  const def = catalog.find((d) => d.id === plan.indicator.replace(/^custom:/, ""));
  if (!def) throw Error("Unknown staged-entry indicator: " + plan.indicator);
  const graph: StrategyGraph = {
    nodes: [
      { id: "setup", type: "indicator", position: { x: 0, y: 80 }, data: customNodeData(def) },
    ],
    edges: [],
  };
  for (const side of ["long", "short"] as const) {
    const fields = plan[side];
    if (!fields) continue;
    for (const field of Object.values(fields))
      if (!def.outputs.includes(field)) throw Error("Unknown indicator output: " + field);
    const test = side + "_signal",
      y = side === "long" ? 0 : 240;
    graph.nodes.push(
      {
        id: test,
        type: "compare",
        position: { x: 280, y },
        data: { op: ">", rightType: "number", rightValue: 0 },
      },
      {
        id: side,
        type: "open_position",
        position: { x: 550, y },
        data: {
          side,
          qtyType: plan.sizing.kind === "fullEquity" ? "fullEquity" : "fixed",
          ...(plan.sizing.kind === "fixed" && { qty: plan.sizing.value }),
          stagedExit: {
            firstFraction: plan.firstFraction,
            moveToBreakeven: plan.moveToBreakeven,
            ...((plan.sizing.kind === "riskCash" || plan.sizing.kind === "riskPct") && { [plan.sizing.kind]: plan.sizing.value }),
          },
        },
      },
    );
    graph.edges.push(
      {
        id: test + "_in",
        source: "setup",
        sourceHandle: fields.signal,
        target: test,
        targetHandle: "left",
      },
      { id: side + "_in", source: test, target: side, targetHandle: "trigger" },
    );
    for (const port of ["stop", "first", "final"] as const)
      graph.edges.push({
        id: side + "_" + port,
        source: "setup",
        sourceHandle: fields[port],
        target: side,
        targetHandle: port,
      });
  }
  if (!plan.long && !plan.short) throw Error("A staged entry requires at least one side.");
  return graph;
}
