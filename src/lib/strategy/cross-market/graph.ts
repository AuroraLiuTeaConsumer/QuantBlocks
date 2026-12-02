import { z } from "zod";
import { customIndicatorSchema } from "../../indicators/custom-schema";
import { indicatorDefinition } from "../../indicators/custom-node";

export const kinds = ["market", "indicator", "constant", "compare", "and", "or", "target", "portfolio"] as const;
const node = z.object({
  id: z.string().min(1).max(100),
  kind: z.enum(kinds),
  model: z.enum(["equal-weight","betting-against-beta","custom-portfolio"]).optional(),
  settings: z.record(z.string(), z.unknown()).optional(),
  x: z.number().finite(),
  y: z.number().finite(),
  symbol: z.string().optional(),
  indicatorId: z.string().optional(),
  customDefinition: customIndicatorSchema.optional(),
  params: z.record(z.string(), z.union([z.number().finite(), z.string()])).default({}),
  field: z.string().optional(),
  value: z.number().finite().optional(),
  op: z.enum([">", "<", ">=", "<="]).optional(),
});
export const graphShape = z.object({
  nodes: z.array(node).max(100),
  edges: z
    .array(
      z.object({
        from: z.string(),
        to: z.string(),
        port: z.enum(["a", "b"]),
      }),
    )
    .max(200),
});
export type MarketGraph = z.infer<typeof graphShape>;
export type MarketNode = MarketGraph["nodes"][number];
export function inputs(kind: MarketNode["kind"]): ("a" | "b")[] {
  if (["compare", "and", "or"].includes(kind)) return ["a", "b"];
  return kind === "indicator" || kind === "target" ? ["a"] : [];
}
export function orderedNodes(graph: MarketGraph) {
  if (graph.nodes.some(n => n.kind === "portfolio")) {
    const [node] = graph.nodes;
    if (graph.nodes.length !== 1 || graph.edges.length || !node.model || !node.settings)
      throw Error("A portfolio model must be a standalone node with settings.");
    return [node];
  }
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  if (byId.size !== graph.nodes.length) throw Error("Duplicate node ID");
  const ordered: MarketNode[] = [],
    visiting = new Set<string>(),
    done = new Set<string>(),
    targets = new Set<string>();
  for (const e of graph.edges)
    if (!byId.has(e.from) || !byId.has(e.to)) throw Error("Connection to missing node");
  function visit(n: MarketNode) {
    if (done.has(n.id)) return;
    if (visiting.has(n.id)) throw Error("Graph contains a cycle");
    visiting.add(n.id);
    const incoming = graph.edges.filter((e) => e.to === n.id);
    const ports = inputs(n.kind);
    if (incoming.length !== ports.length)
      throw Error(n.kind + " requires " + ports.length + " inputs");
    for (const port of ports) {
      const edge = incoming.find((e) => e.port === port);
      if (!edge) throw Error("Missing input " + port + " on " + n.kind);
      const source = byId.get(edge.from)!;
      const allowed =
        n.kind === "indicator"
          ? ["market"]
          : n.kind === "compare"
            ? ["indicator", "market", "constant"]
            : ["and", "or", "compare"];
      if (!allowed.includes(source.kind))
        throw Error("Invalid connection from " + source.kind + " to " + n.kind);
      visit(source);
    }
    if ((n.kind === "market" || n.kind === "target") && !n.symbol) throw Error("Choose a market");
    if (n.kind === "target") {
      if (targets.has(n.symbol!)) throw Error("Use one target per market");
      targets.add(n.symbol!);
      if (n.value == null || Math.abs(n.value) > 1)
        throw Error("Target weight must be between -1 and 1");
    }
    if (n.kind === "constant" && n.value == null) throw Error("Set a constant value");
    if (n.kind === "indicator") {
      const def = indicatorDefinition({ ...n, indicatorId: n.indicatorId ?? "" });
      if (!def || def.id !== n.indicatorId || !def.outputs.some((o) => o.name === n.field))
        throw Error("Unknown indicator or output");
      for (const p of def.parameters) {
        const v = n.params[p.name] ?? p.default;
        if (
          typeof v !== typeof p.default ||
          (typeof v === "number" &&
            ((p.min != null && v < p.min) ||
              (p.max != null && v > p.max) ||
              (p.type === "integer" && !Number.isInteger(v)))) ||
          (!n.customDefinition && p.options && !p.options.includes(String(v)))
        )
          throw Error("Invalid parameter " + p.name);
      }
    }
    visiting.delete(n.id);
    done.add(n.id);
    ordered.push(n);
  }
  graph.nodes.forEach(visit);
  if (!targets.size) throw Error("Add a target weight");
  return ordered;
}
export const graphParams = z
  .object({
    graph: graphShape,
    warmupBars: z.number().int().min(0).max(2000).default(0),
    maxWeightPerAsset: z.number().positive().max(1).default(1),
    rebalanceEvery: z.number().int().min(1).max(365).default(1),
    maxGrossLeverage: z.number().positive().max(20).default(1),
    minUniverseSize: z.number().int().min(2).default(2),
  })
  .superRefine(({ graph }, ctx) => {
    try {
      orderedNodes(graph);
    } catch (e) {
      ctx.addIssue({ code: "custom", message: (e as Error).message });
    }
  });
