import path from "node:path";
import { execRunner } from "./run-strategy";
import { StrategyGraphSchema } from "../strategy/graphTypes";
import { pythonToGraph } from "../strategy/python-source";

export async function readPythonRules(source: string) {
  const canonical = pythonToGraph(source);
  if (canonical || !source.includes("build_strategy")) return canonical;
  const raw = await execRunner(
    source,
    5000,
    path.join(process.cwd(), "scripts/read_strategy_rules.py"),
  );
  const parsed = StrategyGraphSchema.safeParse(JSON.parse(raw));
  return parsed.success ? parsed.data : null;
}
