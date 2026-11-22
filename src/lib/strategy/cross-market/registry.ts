/**
 * Registry of cross-market strategies.
 *
 * A cross-market strategy is not a node graph: it reads a whole panel and
 * returns target weights, which the visual editor has no vocabulary for. So
 * these are code-defined and selected by key, with their parameters validated
 * from JSON — that is what lets a saved Strategy row, an API request and a CLI
 * run all name the same strategy and get the same behaviour.
 */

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

export const CROSS_MARKET_STRATEGIES = ["betting-against-beta"] as const;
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
