import { NextResponse } from "next/server";
import { listCrossMarketStrategies } from "@/lib/strategy/cross-market/registry";
import { DEFAULT_UNIVERSE } from "@/lib/strategy/cross-market/config";

/**
 * GET /api/cross-market/strategies
 *
 * The cross-market strategies this build knows how to run, with their default
 * parameters. Cross-sectional strategies are code-defined rather than drawn as
 * a graph, so the editor has to ask the server what exists instead of
 * enumerating node types.
 */
export async function GET() {
  return NextResponse.json({
    strategies: listCrossMarketStrategies().map((def) => ({
      kind: def.kind,
      label: def.label,
      description: def.description,
      defaults: def.defaults,
    })),
    defaultUniverse: DEFAULT_UNIVERSE,
  });
}
