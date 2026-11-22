/**
 * Shaping a cross-market run for storage.
 *
 * A `BacktestRun` row holds `metrics` and `log` as JSON, and the existing
 * BacktestPanel reads `metrics` plus `log.equityCurve`. Writing a cross-market
 * run into exactly that shape means the chart, the summary cards and the CSV
 * export keep working without a second rendering path — the cross-sectional
 * detail goes in `log.crossMarket` alongside, for the parts of the UI that
 * know to look for it.
 *
 * The rebalance log is the research payload, and it is also the biggest thing
 * here: a weekly rebalance over six years with 300 instruments in the book is
 * megabytes of weights. It is trimmed before storage — full diagnostics for
 * every rebalance, but per-instrument weights only for a sample — so the run
 * record stays readable in the database.
 */

import type { CrossMarketResult, RebalanceRecord } from "./cross-market";
import type { PanelMeta, UniverseMeta } from "./cross-market-runner";

/** Rebalances kept with their full weight vectors. */
const FULL_WEIGHT_SAMPLES = 12;
/** Per-symbol attribution rows kept at each end of the ranking. */
const ATTRIBUTION_ROWS_PER_END = 20;
/** Warnings kept. */
const WARNING_ROWS = 50;

export interface CrossMarketLog {
  strategyKind: string;
  params: Record<string, unknown>;
  universe: {
    exchange: string;
    timeframe: string;
    requested: number;
    included: number;
    symbols: string[];
    excludedCount: number;
    excludedSample: Array<{ symbol: string; reason: string }>;
  };
  panel: PanelMeta;
  scoredFrom: string;
  scoredTo: string;
  barCount: number;
  exposure: CrossMarketResult["exposure"];
  costs: CrossMarketResult["costs"];
  /** Every rebalance, with weights only on a sample of them. */
  rebalances: Array<Omit<RebalanceRecord, "targetWeights" | "filledWeights"> & {
    targetWeights?: Record<string, number>;
    filledWeights?: Record<string, number>;
    positionCount: number;
  }>;
  attribution: CrossMarketResult["attribution"];
  attributionTruncated: boolean;
  benchmarkCurve: Array<{ time: string; value: number }>;
  warnings: string[];
}

export function buildCrossMarketLog(input: {
  result: CrossMarketResult;
  panelMeta: PanelMeta;
  universeMeta: UniverseMeta;
  strategyKind: string;
  params: Record<string, unknown>;
}): CrossMarketLog {
  const { result, panelMeta, universeMeta, strategyKind, params } = input;

  const sampleEvery = Math.max(
    1,
    Math.ceil(result.rebalances.length / FULL_WEIGHT_SAMPLES),
  );

  return {
    strategyKind,
    params,
    universe: {
      exchange: panelMeta.exchange,
      timeframe: panelMeta.timeframe,
      requested: universeMeta.requested,
      included: universeMeta.included,
      symbols: universeMeta.symbols,
      excludedCount: universeMeta.excluded.length,
      excludedSample: universeMeta.excluded.slice(0, 20),
    },
    panel: panelMeta,
    scoredFrom: result.scoredFrom,
    scoredTo: result.scoredTo,
    barCount: result.barCount,
    exposure: result.exposure,
    costs: result.costs,
    rebalances: result.rebalances.map((r, i) => {
      const keepWeights = i % sampleEvery === 0;
      const { targetWeights, filledWeights, ...rest } = r;
      return {
        ...rest,
        positionCount: Object.keys(filledWeights).length,
        ...(keepWeights ? { targetWeights, filledWeights } : {}),
      };
    }),
    attribution: topAndBottom(result.attribution, ATTRIBUTION_ROWS_PER_END),
    attributionTruncated: result.attribution.length > ATTRIBUTION_ROWS_PER_END * 2,
    // The benchmark is stored as a plain level series: the panel's own
    // equal-weight index, so "did it beat holding the universe?" can be
    // answered from the saved run instead of recomputed.
    benchmarkCurve: result.benchmark.map((c) => ({
      time: c.time,
      value: Math.round(c.close * 100) / 100,
    })),
    warnings: result.warnings.slice(0, WARNING_ROWS),
  };
}

/**
 * The biggest winners and the biggest losers, not just the winners.
 *
 * `attribution` arrives sorted by PnL descending, so a plain `slice(0, n)`
 * keeps only the top of the book — and for a long/short strategy the losing
 * end is the half worth reading. Both ends are kept, in rank order.
 */
function topAndBottom<T>(rows: T[], perEnd: number): T[] {
  if (rows.length <= perEnd * 2) return rows;
  return [...rows.slice(0, perEnd), ...rows.slice(-perEnd)];
}

/** One-line description of the data a cross-market run used. */
export function crossMarketDataSourceLabel(
  panelMeta: PanelMeta,
  universeMeta: UniverseMeta,
): string {
  return (
    `${panelMeta.exchange} ${panelMeta.timeframe} cross-market · ` +
    `${universeMeta.included} instruments · ${panelMeta.barCount} bars · ` +
    `${panelMeta.meanBreadth} mean breadth · ` +
    `${panelMeta.fundingEvents.toLocaleString()} funding events`
  );
}
