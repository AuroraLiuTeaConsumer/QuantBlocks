import path from "node:path";
import type { Strategy } from "@prisma/client";
import { z } from "zod";
import { execRunner } from "../python/run-strategy";
import { readPythonRules } from "../python/read-rules";
import { StrategyGraphSchema } from "../strategy/graphTypes";
import { graphToPython } from "../strategy/python-source";
import { validateGraph } from "../strategy/validator";
import { parseCrossMarketConfig } from "../strategy/cross-market/config";
import { readPortfolioSource } from "../strategy/cross-market/read-source";
import type { Selection } from "./builder-workflow";

export const sourceEditsSchema = z
  .array(z.object({ before: z.string().min(1), after: z.string() }))
  .min(1)
  .max(24);
export function savedImplementation(s: Strategy) {
  if (s.language === "cross_market") {
    if (!s.crossMarketKind) return null;
    const params = (s.params ?? {}) as Record<string, unknown>;
    if (s.crossMarketKind === "python-portfolio" && typeof params.code === "string") {
      const { code, ...settings } = params;
      return { format: "portfolio-python" as const, source: code, settings };
    }
    return {
      format: "portfolio-config" as const,
      source: JSON.stringify(params, null, 2),
      kind: s.crossMarketKind,
    };
  }
  const graph = StrategyGraphSchema.safeParse({ nodes: s.nodes, edges: s.edges });
  const source =
    s.language === "python"
      ? s.pythonCode
      : graph.success && graph.data.nodes.length
        ? graphToPython(graph.data)
        : s.pythonCode;
  if (!source?.trim() || /^\s*def build_strategy\(qb\):\s*pass\s*$/.test(source)) return null;
  return { format: "strategy-python" as const, source };
}
export function applySourceEdits(source: string, edits: z.infer<typeof sourceEditsSchema>) {
  const spans = edits
    .map(({ before, after }) => {
      const start = source.indexOf(before);
      if (start < 0 || source.indexOf(before, start + 1) >= 0)
        throw Error("The edit must match one exact passage in the saved strategy.");
      return { start, end: start + before.length, after };
    })
    .sort((a, b) => b.start - a.start);
  let end = source.length,
    result = source;
  for (const span of spans) {
    if (span.end > end) throw Error("The proposed edits overlap.");
    result = result.slice(0, span.start) + span.after + result.slice(span.end);
    end = span.start;
  }
  return result;
}
export async function patchImplementation(
  s: Strategy,
  selection: Selection,
  edits: z.infer<typeof sourceEditsSchema>,
) {
  const implementation = savedImplementation(s);
  if (!implementation) throw Error("There is no saved implementation to edit.");
  const source = applySourceEdits(implementation.source, edits);
  const portfolio = s.language === "cross_market";
  if (implementation.format !== "portfolio-config") {
    if (source.length > 50000) throw Error("Python source exceeds 50,000 characters.");
    const graph = portfolio ? await readPortfolioSource(source) : await readPythonRules(source);
    if (!graph) {
      const entry = portfolio ? "decide" : "generate_signals";
      const valid = await execRunner(source, 5000, path.resolve("scripts/read_strategy_rules.py"), [
        "entrypoint",
        entry,
      ]);
      if (JSON.parse(valid) !== true)
        throw Error("The edit must preserve valid Python with the strategy entry point.");
    }
    if (!portfolio) {
      const parsed = graph && StrategyGraphSchema.parse(graph);
      if (parsed) {
        const check = validateGraph(parsed);
        if (!check.valid) throw Error(check.errors.map((e) => e.message).join(" "));
      }
      return {
        language: parsed && s.language === "graph" ? "graph" : "python",
        instrument: selection.instrument,
        timeframe: selection.timeframe,
        pythonCode: source,
        nodes: parsed?.nodes ?? [],
        edges: parsed?.edges ?? [],
      };
    }
    if (graph && "nodes" in graph && selection.universe?.symbols) {
      const allowed = selection.universe.symbols;
      if (graph.nodes.some((n) => "symbol" in n && n.symbol && !allowed.includes(n.symbol)))
        throw Error("The edit references a market outside the saved universe.");
    }
  }
  const params =
    implementation.format === "portfolio-config"
      ? JSON.parse(source)
      : { ...(s.params as object), code: source };
  const config = parseCrossMarketConfig({
    crossMarketKind: s.crossMarketKind,
    params,
    universe: selection.universe,
    customIndicators: s.customIndicators,
  });
  return {
    crossMarketKind: config.kind,
    params: config.params,
    universe: config.universe,
    timeframe: config.universe.timeframe,
  };
}
