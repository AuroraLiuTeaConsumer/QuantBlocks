/**
 * Validation and defaults for a stored cross-market strategy.
 *
 * A `Strategy` row with `language = 'cross_market'` carries three JSON fields
 * — `crossMarketKind`, `params`, `universe` — that arrive from the client and
 * are replayed by both the API and the CLI. They are validated here, in one
 * place, so a malformed universe is rejected at the edge instead of surfacing
 * as a confusing engine error several layers in.
 */

import type { MarketGraph } from "./graph";
import { z } from "zod";
import { TIMEFRAMES } from "../../market-data/types";
import type { Exchange, Timeframe } from "../../market-data/types";
import {
  CROSS_MARKET_STRATEGIES,
  getCrossMarketStrategy,
  isCrossMarketStrategyKind,
} from "./registry";
import type { CrossMarketStrategyKind } from "./registry";

// ─── Universe spec ───────────────────────────────────────────────────────────

const EXCHANGES = ["binance", "bybit", "okx", "hyperliquid"] as const;

export const universeSchema = z.object({
  exchange: z.enum(EXCHANGES).default("binance"),
  timeframe: z.enum(TIMEFRAMES).default("1d"),
  /** Explicit symbol list; omit to use everything stored for the exchange. */
  symbols: z.array(z.string().min(1)).min(2).max(2000)
    .refine(symbols => new Set(symbols).size === symbols.length, "Markets must be unique")
    .optional(),
  maxSymbols: z.number().int().min(2).max(2000).optional(),
  /** Minimum stored bars inside the window for an instrument to be included. */
  minBars: z.number().int().min(10).max(10_000).default(120),
  /** Minimum within-lifetime coverage, 0–1. */
  minCoverage: z.number().min(0).max(1).default(0.9),
});

export type UniverseSelection = z.infer<typeof universeSchema>;

export const DEFAULT_UNIVERSE: UniverseSelection = universeSchema.parse({});

// ─── Stored strategy config ──────────────────────────────────────────────────

export interface CrossMarketStrategyConfig {
  kind: CrossMarketStrategyKind;
  params: Record<string, unknown>;
  universe: UniverseSelection;
}

export class CrossMarketConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CrossMarketConfigError";
  }
}

/**
 * Validate the three stored fields into a usable config.
 *
 * Throws `CrossMarketConfigError` with a message meant for the user: these
 * values come from the strategy editor, so a bad window or an unknown strategy
 * key is something they can fix.
 */
export function parseCrossMarketConfig(input: {
  customIndicators?: unknown;
  crossMarketKind?: unknown;
  params?: unknown;
  universe?: unknown;
}): CrossMarketStrategyConfig {
  const kind = input.crossMarketKind;
  if (!isCrossMarketStrategyKind(kind)) {
    throw new CrossMarketConfigError(
      `Unknown cross-market strategy ${JSON.stringify(kind)}. ` +
        `Available: ${CROSS_MARKET_STRATEGIES.join(", ")}.`,
    );
  }

  let universe: UniverseSelection;
  try {
    universe = universeSchema.parse(input.universe ?? {});
  } catch (err) {
    throw new CrossMarketConfigError(`Invalid universe: ${describe(err)}`);
  }

  let params: Record<string, unknown>;
  try {
    params = getCrossMarketStrategy(kind).parseParams(kind === "python-portfolio" && input.customIndicators !== undefined ? { ...(input.params as object ?? {}), indicators: input.customIndicators } : input.params ?? {});
  } catch (err) {
    throw new CrossMarketConfigError(`Invalid ${kind} parameters: ${describe(err)}`);
  }

  if (kind === "graph-portfolio" && universe.symbols) {
    const selected = new Set(universe.symbols);
    for (const node of (params.graph as MarketGraph).nodes) {
      if (node.symbol && !selected.has(node.symbol)) {
        throw new CrossMarketConfigError("Graph market is outside the selected universe: " + node.symbol);
      }
    }
  }
  return { kind, params, universe };
}

/** Human-readable one-liner for a universe selection, for run labels. */
export function describeUniverse(
  universe: UniverseSelection,
  includedCount?: number,
): string {
  const parts = [
    `${universe.exchange} ${universe.timeframe}`,
    universe.symbols
      ? `${universe.symbols.length} named symbols`
      : universe.maxSymbols
        ? `top ${universe.maxSymbols} by history`
        : "all stored symbols",
  ];
  if (includedCount != null) parts.push(`${includedCount} in panel`);
  parts.push(`min ${universe.minBars} bars`);
  parts.push(`min ${(universe.minCoverage * 100).toFixed(0)}% coverage`);
  return parts.join(" · ");
}

export function exchangeOf(universe: UniverseSelection): Exchange {
  return universe.exchange;
}

export function timeframeOf(universe: UniverseSelection): Timeframe {
  return universe.timeframe;
}

function describe(err: unknown): string {
  if (err instanceof z.ZodError) {
    return err.issues
      .map((i) => `${i.path.join(".") || "(root)"} ${i.message.toLowerCase()}`)
      .join("; ");
  }
  return err instanceof Error ? err.message : String(err);
}
