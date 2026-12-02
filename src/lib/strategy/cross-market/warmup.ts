import { DEFAULT_BETA_CONFIG } from "./beta";
import { customPortfolioSchema, customWarmup } from "./custom";
import type { CrossMarketStrategyKind } from "./registry";

export function portfolioWarmup(
  kind: CrossMarketStrategyKind,
  params: Record<string, unknown>,
  minBars: number,
) {
  if (kind === "betting-against-beta") {
    const beta = { ...DEFAULT_BETA_CONFIG, ...((params.beta as object) ?? {}) };
    return Math.max(beta.volWindow, beta.corrWindow + beta.corrOverlap) + 1;
  }
  if (kind === "custom-portfolio")
    return Math.max(minBars, customWarmup(customPortfolioSchema.parse(params)));
  return Math.max(minBars, Number(params.warmupBars ?? 1));
}
