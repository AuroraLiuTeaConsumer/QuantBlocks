import { graphParams } from "./graph";
import { pythonPortfolioSchema } from "../../python/portfolio-schema";
import { PORTFOLIO_PYTHON_TEMPLATE } from "../../indicators/custom-schema";
/**
 * Registry of cross-market strategies.
 *
 * A cross-market strategy is not a node graph: it reads a whole panel and
 * returns target weights, which the visual editor has no vocabulary for. So
 * these are code-defined and selected by key, with their parameters validated
 * from JSON — that is what lets a saved Strategy row, an API request and a CLI
 * run all name the same strategy and get the same behaviour.
 */

import { createCustomPortfolio, customPortfolioSchema, DEFAULT_CUSTOM_PORTFOLIO } from "./custom";
import { z } from "zod";
import type { CrossMarketStrategy } from "../../backtest/cross-market";
import type { Panel } from "../../backtest/panel";
import { createBabStrategy, DEFAULT_BAB_PARAMS } from "./betting-against-beta";
import { DEFAULT_BETA_CONFIG } from "./beta";

// ─── Parameter schemas ───────────────────────────────────────────────────────

const betaConfigSchema = z
  .object({
    volWindow: z.number().int().min(10).max(3650),
    corrWindow: z.number().int().min(10).max(3650),
    corrOverlap: z.number().int().min(1).max(30),
    shrinkage: z.number().min(0).max(1),
    minObservations: z.number().int().min(5).max(3650),
    marketProxy: z.string().min(1),
    marketMinAssets: z.number().int().min(1).max(500),
  })
  .partial();

const babParamsSchema = z
  .object({
    rebalanceEvery: z.number().int().min(1).max(365),
    beta: betaConfigSchema,
    minUniverseSize: z.number().int().min(4).max(1000),
    minHistoryBars: z.number().int().min(10).max(3650),
    minDollarVolume: z.number().min(0),
    liquidityWindow: z.number().int().min(1).max(365),
    minLegBeta: z.number().min(0.01).max(2),
    maxGrossLeverage: z.number().min(0.1).max(20),
    maxWeightPerAsset: z.number().min(0.001).max(1),
  })
  .partial();

// ─── Registry ────────────────────────────────────────────────────────────────

export const CROSS_MARKET_STRATEGIES = ["betting-against-beta", "equal-weight", "custom-portfolio", "python-portfolio","graph-portfolio"] as const;
export type CrossMarketStrategyKind = (typeof CROSS_MARKET_STRATEGIES)[number];

export function isCrossMarketStrategyKind(v: unknown): v is CrossMarketStrategyKind {
  return (
    typeof v === "string" &&
    (CROSS_MARKET_STRATEGIES as readonly string[]).includes(v)
  );
}

export interface CrossMarketStrategyDefinition {
  kind: CrossMarketStrategyKind;
  label: string;
  description: string;
  /** Defaults shown in the UI and used when a field is omitted. */
  defaults: Record<string, unknown>;
  /** Validate and normalise params from untrusted JSON. */
  parseParams(raw: unknown): Record<string, unknown>;
  create(panel: Panel, params: Record<string, unknown>): CrossMarketStrategy;
}

const definitions: Record<CrossMarketStrategyKind, CrossMarketStrategyDefinition> = {
  "graph-portfolio": {kind:"graph-portfolio",label:"Multi-market graph",description:"Connect market indicators to portfolio targets.",defaults:{},parseParams:raw=>graphParams.parse(raw),create(){throw Error("Market graphs require async preparation")}},
  "python-portfolio": {
    kind: "python-portfolio", label: "Python portfolio", description: "Write decide(history) to allocate across selected markets.",
    defaults: pythonPortfolioSchema.parse({code: PORTFOLIO_PYTHON_TEMPLATE}),
    parseParams: raw => {
      const code = (raw as {code?: unknown} | null)?.code;
      if (typeof code === "string" && /^def build_portfolio\s*\(/m.test(code))
        return pythonPortfolioSchema.extend({
          warmupBars: z.number().int().min(0).max(2000).default(0),
          maxGrossLeverage: z.number().positive().max(20).default(1),
          rebalanceEvery: z.number().int().min(1).max(365).default(1),
        }).parse(raw);
      return pythonPortfolioSchema.parse(raw);
    },
    create() { throw new Error("Python portfolios require async preparation"); },
  },
  "custom-portfolio": {
    kind: "custom-portfolio", label: "Custom AI portfolio",
    description: "Rank, filter and allocate markets using your own portfolio rules.",
    defaults: DEFAULT_CUSTOM_PORTFOLIO,
    parseParams: raw => customPortfolioSchema.parse(raw),
    create: (panel, params) => createCustomPortfolio(panel, params),
  },
  "equal-weight": {
    kind: "equal-weight", label: "Equal-weight portfolio",
    description: "Hold the selected markets long with equal weights. Rebalance on the chosen bar interval.",
    defaults: { rebalanceEvery: 20, maxGrossLeverage: 1, minUniverseSize: 2 },
    parseParams(raw) {
      return z.object({
        rebalanceEvery: z.number().int().min(1).max(365).default(20),
        maxGrossLeverage: z.number().positive().max(20).default(1),
        minUniverseSize: z.number().int().min(2).max(2000).default(2),
      }).parse(raw ?? {});
    },
    create(_panel, raw) {
      const p = this.parseParams(raw) as { rebalanceEvery: number; maxGrossLeverage: number; minUniverseSize: number };
      let last: number | null = null;
      return {
        name: "equal-weight", warmupBars: 1,
        snapshot: () => last,
        restore: value => { last = typeof value === "number" ? value : null; },
        decide(ctx) {
          if (last !== null && ctx.index - last < p.rebalanceEvery) return null;
          last = ctx.index;
          const eligible = ctx.tradable;
          const weights = eligible.length >= p.minUniverseSize
            ? Object.fromEntries(eligible.map(symbol => [symbol, p.maxGrossLeverage / eligible.length])) : {};
          return { weights, diagnostics: { universeSize: eligible.length,
            reason: eligible.length < p.minUniverseSize ? "Not enough quoted markets; holding cash" : "Equal-weight rebalance" } };
        },
      };
    },
  },
  "betting-against-beta": {
    kind: "betting-against-beta",
    label: "Betting Against Beta",
    description:
      "Frazzini-Pedersen BAB: rank the cross-section by beta against an " +
      "equal-weight index, go long the low-beta half levered to beta 1 and " +
      "short the high-beta half delevered to beta 1. Ex-ante market-neutral; " +
      "the long leg is levered above 1x by construction.",
    defaults: { ...DEFAULT_BAB_PARAMS, beta: DEFAULT_BETA_CONFIG },
    parseParams(raw) {
      return babParamsSchema.parse(raw ?? {}) as Record<string, unknown>;
    },
    create(panel, params) {
      return createBabStrategy(panel, babParamsSchema.parse(params ?? {}));
    },
  },
};

export function getCrossMarketStrategy(
  kind: CrossMarketStrategyKind,
): CrossMarketStrategyDefinition {
  const def = definitions[kind];
  if (!def) {
    throw new Error(
      `Unknown cross-market strategy "${kind}". Available: ${CROSS_MARKET_STRATEGIES.join(", ")}`,
    );
  }
  return def;
}

export function listCrossMarketStrategies(): CrossMarketStrategyDefinition[] {
  return Object.values(definitions);
}
