/**
 * Betting Against Beta (BAB) — vanilla Frazzini & Pedersen (2014), applied to
 * a cross-section of crypto perpetuals.
 *
 * The claim being tested: leverage-constrained investors bid up high-beta
 * assets, so high beta is overpriced relative to the CAPM line and low beta
 * is underpriced. If so, a portfolio that is long low-beta assets *levered up
 * to beta 1* and short high-beta assets *delevered down to beta 1* earns a
 * positive return with no market exposure.
 *
 * Construction, exactly as in §3.2 of the paper:
 *
 *   1. Rank every eligible instrument by its estimated beta.
 *   2. z_i is the rank, z̄ its cross-sectional mean. With
 *      k = 2 / Σ|z_i − z̄|, the long weights are w_L = k·(z̄ − z)⁺ and the
 *      short weights w_H = k·(z − z̄)⁺. Each leg sums to 1, so weight grows
 *      with distance from the median rather than being spread evenly — the
 *      bet is on the extremes, not on everything below average.
 *   3. β_L = Σ w_L,i β_i and β_H = Σ w_H,i β_i are the leg betas. Scale the
 *      long leg by 1/β_L and the short leg by 1/β_H. Both legs then carry
 *      beta 1 and the book's ex-ante market beta is zero:
 *
 *          r_BAB = (r_L − r_f)/β_L − (r_H − r_f)/β_H
 *
 * Two parts of this are the whole strategy and need saying plainly, because
 * they are what makes it different from "long cheap coins, short expensive
 * ones":
 *
 *   - Beta neutrality is the point. The returns are supposed to come from the
 *     slope of the security market line being too flat, not from market
 *     direction. If the book is net long, a crypto bull market will flatter it
 *     and a crash will gut it, and neither tells you anything about BAB.
 *
 *   - The leverage is structural, not a dial. 1/β_L above 1 is the position
 *     taken by the investor the paper says is *not* leverage-constrained. In
 *     crypto, low-beta coins have betas well under 1 against an equal-weight
 *     index, so the long leg routinely levers 2–3×. That is faithful to the
 *     paper and it is also the strategy's main risk; `maxGrossLeverage` caps
 *     it by scaling both legs together, which preserves beta neutrality while
 *     bounding gross exposure.
 *
 * What "vanilla" rules out here: no volatility targeting, no stop-losses, no
 * sector neutrality, no funding-rate or momentum overlay, no optimisation of
 * the windows. The parameters are the paper's where crypto history allows them.
 */

import type {
  CrossMarketContext,
  CrossMarketStrategy,
  TargetPortfolio,
} from "../../backtest/cross-market";
import type { Panel } from "../../backtest/panel";
import { BetaEstimator, DEFAULT_BETA_CONFIG } from "./beta";
import type { BetaConfig, BetaEstimate } from "./beta";

// ─── Params ──────────────────────────────────────────────────────────────────

export interface BabParams {
  /** Bars between rebalances. 20 on daily bars is roughly monthly, as in the paper. */
  rebalanceEvery: number;
  /** Beta estimation settings. */
  beta: Partial<BetaConfig>;
  /**
   * Minimum instruments in the cross-section before the strategy will trade.
   * A beta sort across six coins is noise, not a cross-section.
   */
  minUniverseSize: number;
  /**
   * Bars of history an instrument needs before it is eligible. Defaults to the
   * correlation window, so an instrument enters the sort only once its beta is
   * measured over the same span as everyone else's.
   */
  minHistoryBars?: number;
  /**
   * Minimum median dollar volume over `liquidityWindow` bars. Crypto's long
   * tail includes instruments that trade a few thousand dollars a day; a
   * strategy that "holds" them is reporting prices it could not have traded at.
   */
  minDollarVolume: number;
  liquidityWindow: number;
  /**
   * Floor applied to each leg's beta before taking 1/β. Without it a leg beta
   * near zero asks for unbounded leverage off what is probably an estimation
   * error.
   */
  minLegBeta: number;
  /** Cap on Σ|weight|. Both legs scale down together, so beta stays neutral. */
  maxGrossLeverage: number;
  /**
   * Cap on any single instrument's absolute weight, applied after leg scaling.
   * Keeps a thin cross-section from putting a third of the book in one coin.
   */
  maxWeightPerAsset: number;
}

export const DEFAULT_BAB_PARAMS: BabParams = {
  rebalanceEvery: 20,
  beta: DEFAULT_BETA_CONFIG,
  minUniverseSize: 20,
  minDollarVolume: 1_000_000,
  liquidityWindow: 30,
  minLegBeta: 0.25,
  maxGrossLeverage: 4,
  maxWeightPerAsset: 0.15,
};

// ─── Per-rebalance diagnostics ───────────────────────────────────────────────

export interface BabDiagnostics {
  universeSize: number;
  /** Instruments that had a bar but no usable beta or failed a filter. */
  droppedCount: number;
  longLegBeta: number;
  shortLegBeta: number;
  longLeverage: number;
  shortLeverage: number;
  grossLeverage: number;
  /** Portfolio beta after leg scaling and capping: the neutrality check. */
  portfolioBeta: number;
  leverageCapped: boolean;
  /**
   * True when `maxWeightPerAsset` bound at least one instrument. Worth
   * watching: unlike the gross-leverage cap, which scales both legs together,
   * clamping single weights is asymmetric and leaves the book slightly off
   * beta-neutral — `portfolioBeta` shows by how much.
   */
  weightCapped: boolean;
  medianBeta: number;
  minBeta: number;
  maxBeta: number;
  /** The extremes actually traded, for eyeballing what the sort picked. */
  topLongs: Array<{ symbol: string; beta: number; weight: number }>;
  topShorts: Array<{ symbol: string; beta: number; weight: number }>;
}

// ─── Strategy ────────────────────────────────────────────────────────────────

export function createBabStrategy(
  panel: Panel,
  params: Partial<BabParams> = {},
): CrossMarketStrategy {
  const p: BabParams = {
    ...DEFAULT_BAB_PARAMS,
    ...params,
    beta: { ...DEFAULT_BETA_CONFIG, ...(params.beta ?? {}) },
  };

  const estimator = new BetaEstimator(panel, p.beta);
  const betaCfg: BetaConfig = { ...DEFAULT_BETA_CONFIG, ...p.beta };
  const minHistory = p.minHistoryBars ?? betaCfg.corrWindow;

  // Beta needs the longer of the two windows plus the overlap it is built on.
  const warmupBars =
    Math.max(betaCfg.volWindow, betaCfg.corrWindow + betaCfg.corrOverlap) + 1;

  let lastRebalanceIndex: number | null = null;

  return {
    name: "betting-against-beta",
    warmupBars,
    snapshot: () => lastRebalanceIndex,
    restore: (state) => { lastRebalanceIndex = typeof state === "number" ? state : null; },

    decide(ctx: CrossMarketContext): TargetPortfolio | null {
      if (
        lastRebalanceIndex !== null &&
        ctx.index - lastRebalanceIndex < p.rebalanceEvery
      ) {
        return null; // not a rebalance date: hold the book, pay no turnover
      }

      const eligible = ctx.tradable.filter((symbol) =>
        isEligible(panel, symbol, ctx.index, minHistory, p),
      );
      const estimates = estimator.estimateCrossSection(eligible, ctx.index);

      if (estimates.length < p.minUniverseSize) {
        // Too thin to sort. Go flat rather than trade a cross-section of five.
        lastRebalanceIndex = ctx.index;
        return {
          weights: {},
          diagnostics: {
            universeSize: estimates.length,
            reason:
              `fewer than ${p.minUniverseSize} instruments with an estimable beta ` +
              `(${estimates.length}); holding no position`,
          },
        };
      }

      lastRebalanceIndex = ctx.index;
      return buildPortfolio(estimates, ctx.tradable.length, p);
    },
  };
}

// ─── Portfolio construction ──────────────────────────────────────────────────

/**
 * Turn a cross-section of betas into the rank-weighted, beta-neutral book.
 *
 * Exported for testing: the weighting and the leg scaling are the parts worth
 * checking directly against the paper's definitions.
 */
export function buildPortfolio(
  estimates: BetaEstimate[],
  tradableCount: number,
  p: BabParams,
): TargetPortfolio {
  // ── 1. Rank by beta, ascending: rank 1 is the lowest-beta instrument ─────
  const sorted = [...estimates].sort((a, b) => a.beta - b.beta);
  const n = sorted.length;
  const ranks = new Map<string, number>();
  sorted.forEach((est, i) => ranks.set(est.symbol, i + 1));

  const meanRank = (n + 1) / 2;

  // ── 2. k = 2 / Σ|z − z̄| normalises each leg to sum to 1 ─────────────────
  const absDeviation = sorted.reduce(
    (s, est) => s + Math.abs((ranks.get(est.symbol) ?? 0) - meanRank),
    0,
  );
  if (absDeviation === 0) {
    return { weights: {}, diagnostics: { universeSize: n, reason: "degenerate ranks" } };
  }
  const k = 2 / absDeviation;

  const longWeights = new Map<string, number>();
  const shortWeights = new Map<string, number>();

  for (const est of sorted) {
    const z = ranks.get(est.symbol) ?? 0;
    const dev = meanRank - z;
    if (dev > 0) longWeights.set(est.symbol, k * dev);
    else if (dev < 0) shortWeights.set(est.symbol, k * -dev);
    // dev === 0 (the exact median of an odd-sized cross-section) gets no weight.
  }

  // ── 3. Leg betas, then lever each leg to beta 1 ─────────────────────────
  const betaOf = new Map(sorted.map((e) => [e.symbol, e.beta]));
  const legBeta = (leg: Map<string, number>) => {
    let b = 0;
    for (const [symbol, w] of leg) b += w * (betaOf.get(symbol) ?? 0);
    return b;
  };

  const rawLongBeta = legBeta(longWeights);
  const rawShortBeta = legBeta(shortWeights);

  // Floor the magnitudes before inverting. A leg beta at or below zero means
  // the sort has produced something the construction does not describe (an
  // all-negative-beta low leg), so the floor also keeps the sign sane.
  const longBeta = Math.max(Math.abs(rawLongBeta), p.minLegBeta);
  const shortBeta = Math.max(Math.abs(rawShortBeta), p.minLegBeta);

  let longLeverage = 1 / longBeta;
  let shortLeverage = 1 / shortBeta;

  // ── 4. Cap gross exposure, scaling both legs by the same factor ─────────
  let leverageCapped = false;
  const gross = longLeverage + shortLeverage;
  if (gross > p.maxGrossLeverage) {
    const scale = p.maxGrossLeverage / gross;
    longLeverage *= scale;
    shortLeverage *= scale;
    leverageCapped = true;
  }

  // ── 5. Emit signed weights ──────────────────────────────────────────────
  const weights: Record<string, number> = {};
  let weightCapped = false;

  const emit = (symbol: string, raw: number) => {
    const capped = clamp(raw, p.maxWeightPerAsset);
    if (capped !== raw) weightCapped = true;
    weights[symbol] = capped;
  };

  for (const [symbol, w] of longWeights) emit(symbol, w * longLeverage);
  for (const [symbol, w] of shortWeights) emit(symbol, -w * shortLeverage);

  // ── Diagnostics: report the realised book, not the intended one ─────────
  let portfolioBeta = 0;
  let grossLeverage = 0;
  for (const [symbol, w] of Object.entries(weights)) {
    portfolioBeta += w * (betaOf.get(symbol) ?? 0);
    grossLeverage += Math.abs(w);
  }

  const betas = sorted.map((e) => e.beta);
  /** The five instruments a leg puts the most weight on. */
  const ranked = (leg: Map<string, number>) =>
    [...leg.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([symbol]) => ({
        symbol,
        beta: round4(betaOf.get(symbol) ?? 0),
        weight: round4(weights[symbol] ?? 0),
      }));

  const diagnostics: BabDiagnostics = {
    universeSize: n,
    droppedCount: Math.max(0, tradableCount - n),
    longLegBeta: round4(rawLongBeta),
    shortLegBeta: round4(rawShortBeta),
    longLeverage: round4(longLeverage),
    shortLeverage: round4(shortLeverage),
    grossLeverage: round4(grossLeverage),
    portfolioBeta: round4(portfolioBeta),
    leverageCapped,
    weightCapped,
    medianBeta: round4(betas[Math.floor(n / 2)]),
    minBeta: round4(betas[0]),
    maxBeta: round4(betas[n - 1]),
    topLongs: ranked(longWeights),
    topShorts: ranked(shortWeights),
  };

  return { weights, diagnostics: diagnostics as unknown as Record<string, unknown> };
}

// ─── Eligibility ─────────────────────────────────────────────────────────────

/**
 * Whether an instrument may enter the cross-section at `index`.
 *
 * Both filters exist to stop the sort from being won by instruments that
 * cannot be traded: too little history for a comparable beta, or too little
 * turnover to hold a position of any size.
 */
function isEligible(
  panel: Panel,
  symbol: string,
  index: number,
  minHistoryBars: number,
  p: BabParams,
): boolean {
  const series = panel.series[symbol];
  if (!series || series.firstBarIndex < 0) return false;
  if (index - series.firstBarIndex < minHistoryBars) return false;

  if (p.minDollarVolume > 0) {
    const dv = medianDollarVolume(panel, symbol, index, p.liquidityWindow);
    if (dv == null || dv < p.minDollarVolume) return false;
  }

  return true;
}

/**
 * Median of close × volume over the trailing window.
 *
 * The median rather than the mean: a single listing-day volume spike is
 * common in crypto and would wave an otherwise untradable instrument through.
 */
function medianDollarVolume(
  panel: Panel,
  symbol: string,
  index: number,
  window: number,
): number | null {
  const bars = panel.series[symbol]?.bars;
  if (!bars) return null;

  const values: number[] = [];
  for (let i = Math.max(0, index - window + 1); i <= index; i++) {
    const bar = bars[i];
    if (!bar) continue;
    values.push(bar.close * bar.volume);
  }
  if (values.length === 0) return null;

  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  return values.length % 2 === 0
    ? (values[mid - 1] + values[mid]) / 2
    : values[mid];
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function clamp(weight: number, maxAbs: number): number {
  if (maxAbs <= 0) return weight;
  return Math.max(-maxAbs, Math.min(maxAbs, weight));
}

function round4(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}
