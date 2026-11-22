/**
 * Rolling beta estimation for a panel of instruments.
 *
 * Follows Frazzini & Pedersen (2014), "Betting Against Beta", §3.1, which
 * estimates beta as the product of two separately measured pieces rather than
 * from one OLS regression:
 *
 *     β̂_i = ρ̂_i · (σ̂_i / σ̂_m)
 *
 * Why not just regress? Because the two inputs are best measured over
 * different windows. Volatilities move quickly and are well estimated from a
 * shorter window of single-period returns; correlations move slowly and need a
 * longer window, measured on *overlapping multi-period* returns so that
 * instruments which do not trade in lockstep are not assigned an artificially
 * low correlation. In crypto that matters as much as it does in equities:
 * perps trade continuously, but liquidity and reaction speed differ enough
 * across a 500-coin cross-section that a one-day correlation understates how
 * the tail of the universe actually moves with it.
 *
 * The estimate is then shrunk toward the cross-sectional mean of 1:
 *
 *     β_i = w · β̂_i + (1 − w) · 1,     w = 0.6 in the paper
 *
 * Shrinkage is not cosmetic. The sort that follows takes the extremes of the
 * beta distribution, which is exactly where estimation error concentrates, and
 * the leverage applied to each leg is 1/β — so an understated beta is
 * rewarded with a larger position. Shrinking pulls both effects in.
 */

import type { Panel } from "../../backtest/panel";
import { equalWeightMarketReturns, returnAt } from "../../backtest/panel";

// ─── Config ──────────────────────────────────────────────────────────────────

export interface BetaConfig {
  /** Bars of single-period returns used for each volatility. */
  volWindow: number;
  /** Bars used for the correlation window. */
  corrWindow: number;
  /**
   * Periods summed into each overlapping return used for the correlation.
   * 3 in the paper (three daily returns), to absorb non-synchronous trading.
   */
  corrOverlap: number;
  /** Shrinkage weight on the time-series estimate; 1 − w goes to beta = 1. */
  shrinkage: number;
  /** Minimum non-null observations required in each window. */
  minObservations: number;
  /**
   * Market proxy. 'equalWeight' is the cross-sectional mean return of the
   * panel; a symbol name uses that instrument's own returns instead.
   */
  marketProxy: "equalWeight" | string;
  /** Instruments needed before the equal-weight proxy is defined at a bar. */
  marketMinAssets: number;
}

export const DEFAULT_BETA_CONFIG: BetaConfig = {
  // One year of daily bars for vol, as in the paper.
  volWindow: 365,
  // The paper uses five years for correlation. Most crypto perps have not
  // existed for five years, and demanding it would shrink the universe to a
  // handful of 2019 listings — which is itself a survivorship filter. One year
  // keeps the cross-section wide; `minObservations` guards the estimate.
  corrWindow: 365,
  corrOverlap: 3,
  shrinkage: 0.6,
  minObservations: 120,
  marketProxy: "equalWeight",
  marketMinAssets: 5,
};

// ─── Result ──────────────────────────────────────────────────────────────────

export interface BetaEstimate {
  symbol: string;
  /** Shrunk beta — the number the sort and the leg leverage use. */
  beta: number;
  /** Raw ρ·(σ_i/σ_m) before shrinkage. */
  rawBeta: number;
  correlation: number;
  /** Annualisation-free per-bar volatilities. */
  vol: number;
  marketVol: number;
  /** Observations backing the vol and correlation windows. */
  volObs: number;
  corrObs: number;
}

// ─── Estimator ───────────────────────────────────────────────────────────────

/**
 * Pre-computes log-return series for a panel once, then answers beta queries
 * at any slot.
 *
 * Built once per backtest: a monthly rebalance over six years of daily bars
 * asks for ~70 cross-sections of up to 500 betas each, and recomputing the
 * return series for every one of them would dominate the run.
 */
export class BetaEstimator {
  private readonly config: BetaConfig;
  /** Log returns per symbol, aligned to the panel timeline; null where absent. */
  private readonly logReturns: Record<string, (number | null)[]> = {};
  /** Market log returns, aligned to the panel timeline. */
  private readonly marketLogReturns: (number | null)[];
  /** Overlapping k-period sums, per symbol and for the market. */
  private readonly overlap: Record<string, (number | null)[]> = {};
  private readonly marketOverlap: (number | null)[];

  constructor(
    private readonly panel: Panel,
    config: Partial<BetaConfig> = {},
  ) {
    this.config = { ...DEFAULT_BETA_CONFIG, ...config };

    for (const symbol of panel.symbols) {
      this.logReturns[symbol] = toLogReturns(panel, symbol);
    }

    this.marketLogReturns = this.buildMarketReturns();

    for (const symbol of panel.symbols) {
      this.overlap[symbol] = rollingSum(
        this.logReturns[symbol],
        this.config.corrOverlap,
      );
    }
    this.marketOverlap = rollingSum(this.marketLogReturns, this.config.corrOverlap);
  }

  /** The market proxy's log-return series, exposed for diagnostics. */
  get marketReturns(): (number | null)[] {
    return this.marketLogReturns;
  }

  /**
   * Estimate beta for `symbol` using data up to and including slot `index`.
   *
   * Returns null when either window has too few observations — an unestimable
   * beta must drop the instrument from the cross-section, not default to 1,
   * which would place it in the middle of the sort on no evidence.
   */
  estimate(symbol: string, index: number): BetaEstimate | null {
    const { volWindow, corrWindow, shrinkage, minObservations } = this.config;

    const assetReturns = this.logReturns[symbol];
    if (!assetReturns) return null;

    const assetVol = windowStd(assetReturns, index, volWindow, minObservations);
    const marketVol = windowStd(
      this.marketLogReturns,
      index,
      volWindow,
      minObservations,
    );
    if (assetVol == null || marketVol == null || marketVol.std <= 0) return null;

    const corr = windowCorrelation(
      this.overlap[symbol],
      this.marketOverlap,
      index,
      corrWindow,
      minObservations,
    );
    if (corr == null) return null;

    const rawBeta = corr.value * (assetVol.std / marketVol.std);
    if (!Number.isFinite(rawBeta)) return null;

    return {
      symbol,
      beta: shrinkage * rawBeta + (1 - shrinkage) * 1,
      rawBeta,
      correlation: corr.value,
      vol: assetVol.std,
      marketVol: marketVol.std,
      volObs: assetVol.n,
      corrObs: corr.n,
    };
  }

  /** Estimate beta for every symbol that has one at `index`. */
  estimateCrossSection(symbols: string[], index: number): BetaEstimate[] {
    const out: BetaEstimate[] = [];
    for (const symbol of symbols) {
      const est = this.estimate(symbol, index);
      if (est) out.push(est);
    }
    return out;
  }

  private buildMarketReturns(): (number | null)[] {
    const { marketProxy, marketMinAssets } = this.config;

    if (marketProxy !== "equalWeight") {
      const series = this.logReturns[marketProxy];
      if (!series) {
        throw new Error(
          `Beta market proxy "${marketProxy}" is not in the panel. ` +
            `Use 'equalWeight' or a symbol the panel contains.`,
        );
      }
      return series;
    }

    // The equal-weight proxy is built from simple returns and converted to
    // logs, so that the index the betas are measured against is the same
    // index the backtest reports as its buy-and-hold benchmark.
    const simple = equalWeightMarketReturns(this.panel, marketMinAssets);
    return simple.map((r) => (r == null || r <= -1 ? null : Math.log1p(r)));
  }
}

// ─── Series helpers ──────────────────────────────────────────────────────────

function toLogReturns(panel: Panel, symbol: string): (number | null)[] {
  const out: (number | null)[] = new Array(panel.timeline.length).fill(null);
  for (let i = 1; i < panel.timeline.length; i++) {
    const r = returnAt(panel, symbol, i);
    out[i] = r == null || r <= -1 ? null : Math.log1p(r);
  }
  return out;
}

/**
 * Sum each window of `k` consecutive values, yielding overlapping k-period
 * returns. A window containing a hole yields null: a three-day return that
 * silently spans a five-day gap is not a three-day return.
 */
function rollingSum(series: (number | null)[], k: number): (number | null)[] {
  const out: (number | null)[] = new Array(series.length).fill(null);
  if (k <= 1) return series.slice();

  for (let i = k - 1; i < series.length; i++) {
    let sum = 0;
    let ok = true;
    for (let j = i - k + 1; j <= i; j++) {
      const v = series[j];
      if (v == null) {
        ok = false;
        break;
      }
      sum += v;
    }
    out[i] = ok ? sum : null;
  }

  return out;
}

/** Sample standard deviation over the `window` slots ending at `index`. */
function windowStd(
  series: (number | null)[],
  index: number,
  window: number,
  minObs: number,
): { std: number; n: number } | null {
  const start = Math.max(0, index - window + 1);
  let sum = 0;
  let n = 0;
  for (let i = start; i <= index; i++) {
    const v = series[i];
    if (v == null) continue;
    sum += v;
    n++;
  }
  if (n < minObs || n < 2) return null;

  const mean = sum / n;
  let sq = 0;
  for (let i = start; i <= index; i++) {
    const v = series[i];
    if (v == null) continue;
    sq += (v - mean) ** 2;
  }
  const std = Math.sqrt(sq / (n - 1));
  return std > 0 ? { std, n } : null;
}

/**
 * Pearson correlation over the `window` slots ending at `index`, using only
 * slots where both series are present.
 */
function windowCorrelation(
  a: (number | null)[],
  b: (number | null)[],
  index: number,
  window: number,
  minObs: number,
): { value: number; n: number } | null {
  const start = Math.max(0, index - window + 1);

  let n = 0;
  let sumA = 0;
  let sumB = 0;
  for (let i = start; i <= index; i++) {
    const x = a[i];
    const y = b[i];
    if (x == null || y == null) continue;
    sumA += x;
    sumB += y;
    n++;
  }
  if (n < minObs || n < 2) return null;

  const meanA = sumA / n;
  const meanB = sumB / n;

  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = start; i <= index; i++) {
    const x = a[i];
    const y = b[i];
    if (x == null || y == null) continue;
    const da = x - meanA;
    const db = y - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }
  if (varA <= 0 || varB <= 0) return null;

  const value = cov / Math.sqrt(varA * varB);
  return Number.isFinite(value) ? { value, n } : null;
}
