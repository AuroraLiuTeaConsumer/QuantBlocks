import { StrategyGraphSchema, type StrategyGraph } from "./graphTypes";

// The Python authoring API uses positional literals only. The reader never executes source.
const literalTokens = /"(?:\\.|[^"\\])*"|\b(?:true|false|null|True|False|None)\b/g;
export function pythonLiteral(value: unknown): string {
  return JSON.stringify(value).replace(
    literalTokens,
    (t) => ({ true: "True", false: "False", null: "None" })[t] ?? t,
  );
}
export function graphToPython(graph: StrategyGraph): string {
  const lines = ["def build_strategy(qb):"];
  for (const node of graph.nodes)
    lines.push(
      "    qb." +
        node.type +
        "(" +
        [node.id, node.data, node.position].map(pythonLiteral).join(", ") +
        ")",
    );
  for (const edge of graph.edges) lines.push("    qb.connect(" + pythonLiteral(edge) + ")");
  if (lines.length === 1) lines.push("    pass");
  return lines.join("\n") + "\n";
}
export function pythonToGraph(source: string): StrategyGraph | null {
  const lines = source
    .split(/\r?\n/)
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() && !l.trimStart().startsWith("#"));
  if (lines.shift() !== "def build_strategy(qb):" || !lines.length) return null;
  const graph: { nodes: unknown[]; edges: unknown[] } = { nodes: [], edges: [] };
  try {
    for (const line of lines) {
      if (line === "    pass") continue;
      const m = /^    qb\.(\w+)\((.*)\)$/.exec(line);
      if (!m) return null;
      const args = JSON.parse(
        "[" +
          m[2].replace(
            literalTokens,
            (t) => {
              if (t === "true" || t === "false" || t === "null")
                throw new Error("Expected a Python literal");
              return ({ True: "true", False: "false", None: "null" })[t] ?? t;
            },
          ) +
          "]",
      );
      if (m[1] === "connect" && args.length === 1) graph.edges.push(args[0]);
      else if (args.length === 3)
        graph.nodes.push({ id: args[0], type: m[1], data: args[1], position: args[2] });
      else return null;
    }
    const parsed = StrategyGraphSchema.safeParse(graph);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function graphSource(nodes: unknown, edges: unknown) {
  const graph = StrategyGraphSchema.parse({ nodes, edges });
  return { ...graph, pythonCode: graphToPython(graph) };
}
