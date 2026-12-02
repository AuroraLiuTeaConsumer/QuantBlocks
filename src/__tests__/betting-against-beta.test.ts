import { describe, it, expect } from "vitest";
import { BetaEstimator, DEFAULT_BETA_CONFIG } from "../lib/strategy/cross-market/beta";
import {
  buildPortfolio,
  createBabStrategy,
  DEFAULT_BAB_PARAMS,
} from "../lib/strategy/cross-market/betting-against-beta";
import type { BabParams } from "../lib/strategy/cross-market/betting-against-beta";
import type { BetaEstimate } from "../lib/strategy/cross-market/beta";
import { runCrossMarketBacktest } from "../lib/backtest/cross-market";
import type { Panel, PanelSeries } from "../lib/backtest/panel";
import type { Candle } from "../lib/backtest/backtest";

const DAY = 86_400_000;

// ─── Synthetic panel ─────────────────────────────────────────────────────────

/**
 * Build a panel from per-symbol return series, so a test can state an
 * instrument's relationship to the market directly.
 */
function panelFromReturns(
  returns: Record<string, number[]>,
  startPrice = 100,
): Panel {
  const symbols = Object.keys(returns);
  const length = Math.max(...symbols.map((s) => returns[s].length)) + 1;
  const timeline = Array.from({ length }, (_, i) =>
    new Date(Date.UTC(2020, 0, 1) + i * DAY).toISOString(),
  );

  const series: Record<string, PanelSeries> = {};
  for (const symbol of symbols) {
    const bars: (Candle | null)[] = [];
    let price = startPrice;
    for (let i = 0; i < length; i++) {
      const prev = price;
      if (i > 0) price = price * (1 + (returns[symbol][i - 1] ?? 0));
      bars.push({
        time: timeline[i],
        open: prev,
        high: Math.max(prev, price),
        low: Math.min(prev, price),
        close: price,
        volume: 1_000_000,
      });
    }
    series[symbol] = {
      symbol,
      bars,
      firstBarIndex: 0,
      lastBarIndex: length - 1,
      coverage: 1,
      barCount: length,
    };
  }

  return {
    exchange: "binance",
    timeframe: "1d",
    timeframeMs: DAY,
    timeline,
    symbols,
    series,
  };
}

/** Deterministic pseudo-random normal-ish draws, so tests do not flake. */
function noise(n: number, scale: number, seed: number): number[] {
  const out: number[] = [];
  let x = seed;
  for (let i = 0; i < n; i++) {
    // Mulberry-style scramble, mapped to roughly [-1, 1].
    x = (x * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    const u = x / 4_294_967_296;
    x = (x * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    const v = x / 4_294_967_296;
    out.push(scale * (Math.sqrt(-2 * Math.log(u + 1e-12)) * Math.cos(2 * Math.PI * v)));
  }
  return out;
}

function estimate(symbol: string, beta: number): BetaEstimate {
  return {
    symbol,
    beta,
    rawBeta: beta,
    correlation: 0.8,
    vol: 0.05,
    marketVol: 0.04,
    volObs: 300,
    corrObs: 300,
  };
}

// ─── Beta estimation ─────────────────────────────────────────────────────────

describe("beta estimation", () => {
  it("recovers a known beta from a factor model", () => {
    const n = 500;
    const market = noise(n, 0.02, 7);
    // HIGH moves 2x the market, LOW moves 0.5x, each with its own small
    // idiosyncratic noise so the correlation is below 1.
    const high = market.map((r, i) => 2 * r + noise(n, 0.004, 11)[i]);
    const low = market.map((r, i) => 0.5 * r + noise(n, 0.004, 13)[i]);
    // A fourth series makes the equal-weight proxy track `market` closely.
    const clone = market.map((r, i) => r + noise(n, 0.001, 17)[i]);

    const panel = panelFromReturns({ HIGH: high, LOW: low, MKT: market, MKT2: clone });
    const estimator = new BetaEstimator(panel, {
      volWindow: 400,
      corrWindow: 400,
      corrOverlap: 1,
      shrinkage: 1, // no shrinkage: test the raw estimate
      minObservations: 100,
      marketMinAssets: 2,
    });

    const hi = estimator.estimate("HIGH", n - 1)!;
    const lo = estimator.estimate("LOW", n - 1)!;

    expect(hi).not.toBeNull();
    // The proxy is the equal-weight mean of all four series, so the betas are
    // scaled by the proxy's own loading rather than equal to 2.0 and 0.5 — but
    // the ordering and the ratio must hold.
    expect(hi.beta).toBeGreaterThan(lo.beta);
    expect(hi.beta / lo.beta).toBeGreaterThan(2.5);
    expect(hi.correlation).toBeGreaterThan(0.5);
  });

  it("shrinks toward one by the configured weight", () => {
    const n = 400;
    const market = noise(n, 0.02, 3);
    const double = market.map((r) => 2 * r);
    const panel = panelFromReturns({ A: double, M: market, M2: market });

    const raw = new BetaEstimator(panel, {
      volWindow: 300,
      corrWindow: 300,
      corrOverlap: 1,
      shrinkage: 1,
      minObservations: 100,
      marketMinAssets: 2,
    }).estimate("A", n - 1)!;

    const shrunk = new BetaEstimator(panel, {
      volWindow: 300,
      corrWindow: 300,
      corrOverlap: 1,
      shrinkage: 0.6,
      minObservations: 100,
      marketMinAssets: 2,
    }).estimate("A", n - 1)!;

    expect(shrunk.beta).toBeCloseTo(0.6 * raw.rawBeta + 0.4, 10);
    // Shrinkage pulls an above-1 estimate down, never past 1.
    expect(shrunk.beta).toBeLessThan(raw.beta);
    expect(shrunk.beta).toBeGreaterThan(1);
  });

  it("returns null rather than a default when a window is too thin", () => {
    const n = 40;
    const market = noise(n, 0.02, 5);
    const panel = panelFromReturns({ A: market.map((r) => 1.5 * r), M: market });

    const estimator = new BetaEstimator(panel, {
      ...DEFAULT_BETA_CONFIG,
      minObservations: 120,
      marketMinAssets: 2,
    });

    // An unestimable beta must drop the instrument, not sit it in the middle
    // of the sort on no evidence.
    expect(estimator.estimate("A", n - 1)).toBeNull();
  });
});

// ─── Portfolio construction ──────────────────────────────────────────────────

describe("BAB portfolio construction", () => {
  // The per-asset cap is tested on its own below; these cases are about the
  // rank weighting and the leg scaling, so it is set out of the way.
  const params: BabParams = { ...DEFAULT_BAB_PARAMS, maxWeightPerAsset: 10, maxGrossLeverage: 20 };

  it("is long low beta and short high beta", () => {
    const estimates = [0.4, 0.7, 1.0, 1.3, 1.6].map((b, i) => estimate(`S${i}`, b));
    const { weights } = buildPortfolio(estimates, estimates.length, params);

    expect(weights.S0).toBeGreaterThan(0); // lowest beta: long
    expect(weights.S4).toBeLessThan(0); // highest beta: short
    // The exact median of an odd cross-section carries no weight.
    expect(weights.S2 ?? 0).toBe(0);
  });

  it("weights by distance from the median rank, not equally", () => {
    const estimates = [0.4, 0.7, 1.0, 1.3, 1.6].map((b, i) => estimate(`S${i}`, b));
    const { weights } = buildPortfolio(estimates, estimates.length, params);

    // Rank 1 is two ranks from the median, rank 2 is one: twice the weight.
    expect(weights.S0 / weights.S1).toBeCloseTo(2, 6);
    expect(Math.abs(weights.S4 / weights.S3)).toBeCloseTo(2, 6);
  });

  it("levers each leg to beta one, leaving the book beta-neutral", () => {
    const estimates = [0.4, 0.6, 0.8, 1.4, 1.6, 1.8].map((b, i) => estimate(`S${i}`, b));
    const { weights, diagnostics } = buildPortfolio(estimates, estimates.length, params);
    const d = diagnostics as Record<string, number>;

    // Portfolio beta is the whole point of the construction.
    expect(d.portfolioBeta).toBeCloseTo(0, 6);
    // The low-beta leg has beta < 1, so it must be levered above 1x.
    expect(d.longLeverage).toBeGreaterThan(1);
    // The high-beta leg has beta > 1, so it must be delevered below 1x.
    expect(d.shortLeverage).toBeLessThan(1);

    // Each leg's weights sum to its leverage: the raw legs each sum to 1.
    // Reported leverage is rounded to 4dp, so compare at that precision.
    const longSum = Object.values(weights).filter((w) => w > 0).reduce((s, w) => s + w, 0);
    const shortSum = Object.values(weights).filter((w) => w < 0).reduce((s, w) => s - w, 0);
    expect(longSum).toBeCloseTo(d.longLeverage, 4);
    expect(shortSum).toBeCloseTo(d.shortLeverage, 4);
  });

  it("caps gross leverage without breaking beta neutrality", () => {
    // Very low betas on the long leg would otherwise ask for huge leverage.
    const estimates = [0.1, 0.15, 0.2, 1.5, 1.6, 1.7].map((b, i) => estimate(`S${i}`, b));

    const uncapped = buildPortfolio(estimates, estimates.length, {
      ...params,
      minLegBeta: 0.01,
      maxGrossLeverage: 100,
    });
    const capped = buildPortfolio(estimates, estimates.length, {
      ...params,
      minLegBeta: 0.01,
      maxGrossLeverage: 3,
    });

    const u = uncapped.diagnostics as Record<string, number>;
    const c = capped.diagnostics as Record<string, number>;

    expect(u.grossLeverage).toBeGreaterThan(3);
    expect(c.grossLeverage).toBeLessThanOrEqual(3.000001);
    expect((capped.diagnostics as Record<string, boolean>).leverageCapped).toBe(true);
    // Scaling both legs by the same factor leaves the book neutral.
    expect(c.portfolioBeta).toBeCloseTo(0, 6);
  });

  it("floors the leg beta so a near-zero estimate cannot demand infinite leverage", () => {
    const estimates = [0.001, 0.002, 1.5, 1.6].map((b, i) => estimate(`S${i}`, b));
    const { diagnostics } = buildPortfolio(estimates, estimates.length, {
      ...params,
      minLegBeta: 0.25,
      maxGrossLeverage: 100,
    });
    const d = diagnostics as Record<string, number>;

    expect(d.longLeverage).toBeCloseTo(1 / 0.25, 6);
  });

  it("clamps any single instrument's weight", () => {
    const estimates = Array.from({ length: 6 }, (_, i) => estimate(`S${i}`, 0.5 + i * 0.2));
    const { weights } = buildPortfolio(estimates, estimates.length, {
      ...DEFAULT_BAB_PARAMS,
      maxWeightPerAsset: 0.1,
      maxGrossLeverage: 20,
    });

    for (const w of Object.values(weights)) {
      expect(Math.abs(w)).toBeLessThanOrEqual(0.1 + 1e-9);
    }
  });

  it("reports when the per-asset cap has pulled the book off beta-neutral", () => {
    const estimates = [0.4, 0.6, 0.8, 1.4, 1.6, 1.8].map((b, i) => estimate(`S${i}`, b));

    const free = buildPortfolio(estimates, estimates.length, params);
    const capped = buildPortfolio(estimates, estimates.length, {
      ...params,
      maxWeightPerAsset: 0.2,
    });

    expect((free.diagnostics as Record<string, boolean>).weightCapped).toBe(false);
    expect((capped.diagnostics as Record<string, boolean>).weightCapped).toBe(true);
    // Clamping single weights is asymmetric, so neutrality is only approximate
    // once it bites — and the diagnostics must say so rather than claim zero.
    expect(Math.abs((capped.diagnostics as Record<string, number>).portfolioBeta)).toBeGreaterThan(0);
  });
});

// ─── Strategy behaviour ──────────────────────────────────────────────────────

describe("BAB strategy", () => {
  it("holds its book between rebalance dates", () => {
    const n = 500;
    const market = noise(n, 0.02, 23);
    const returns: Record<string, number[]> = { M: market };
    for (let i = 0; i < 8; i++) {
      const loading = 0.4 + i * 0.2;
      returns[`S${i}`] = market.map((r, t) => loading * r + noise(n, 0.004, 31 + i)[t]);
    }

    const panel = panelFromReturns(returns);
    const strategy = createBabStrategy(panel, {
      rebalanceEvery: 50,
      minUniverseSize: 5,
      minDollarVolume: 0,
      beta: { volWindow: 200, corrWindow: 200, corrOverlap: 1, minObservations: 100, marketMinAssets: 3 },
    });

    const result = runCrossMarketBacktest(strategy, panel, {
      initialCapital: 100_000,
      feeBps: 5,
      slippageBps: 10,
    });

    // 500 bars, ~200 of warmup, one rebalance every 50 → a handful, not one
    // per bar. The distinction is the difference between monthly turnover and
    // daily turnover.
    expect(result.rebalances.length).toBeGreaterThan(2);
    expect(result.rebalances.length).toBeLessThan(10);
  });

  it("stays flat when the cross-section is too thin to sort", () => {
    const n = 400;
    const market = noise(n, 0.02, 41);
    const panel = panelFromReturns({
      M: market,
      A: market.map((r, t) => 0.5 * r + noise(n, 0.004, 43)[t]),
      B: market.map((r, t) => 1.5 * r + noise(n, 0.004, 47)[t]),
    });

    const strategy = createBabStrategy(panel, {
      minUniverseSize: 20, // more than the panel has
      minDollarVolume: 0,
      rebalanceEvery: 20,
      beta: { volWindow: 200, corrWindow: 200, corrOverlap: 1, minObservations: 100, marketMinAssets: 2 },
    });

    const result = runCrossMarketBacktest(strategy, panel, {
      initialCapital: 100_000,
      feeBps: 5,
      slippageBps: 10,
    });

    expect(result.trades).toHaveLength(0);
    expect(result.exposure.maxGrossLeverage).toBe(0);
    expect(result.metrics.totalReturnPct).toBeCloseTo(0, 6);
  });

  it("excludes instruments below the liquidity floor", () => {
    const n = 400;
    const market = noise(n, 0.02, 53);
    const returns: Record<string, number[]> = { M: market };
    for (let i = 0; i < 6; i++) {
      returns[`S${i}`] = market.map((r, t) => (0.5 + i * 0.2) * r + noise(n, 0.004, 59 + i)[t]);
    }
    const panel = panelFromReturns(returns);

    // Starve one instrument of volume: it must not appear in the book.
    for (const bar of panel.series.S3.bars) {
      if (bar) bar.volume = 1;
    }

    const strategy = createBabStrategy(panel, {
      rebalanceEvery: 100,
      minUniverseSize: 4,
      minDollarVolume: 1_000_000,
      liquidityWindow: 30,
      beta: { volWindow: 200, corrWindow: 200, corrOverlap: 1, minObservations: 100, marketMinAssets: 3 },
    });

    const result = runCrossMarketBacktest(strategy, panel, {
      initialCapital: 100_000,
      feeBps: 5,
      slippageBps: 10,
    });

    for (const r of result.rebalances) {
      expect(Object.keys(r.targetWeights)).not.toContain("S3");
    }
  });
});

it("restores BAB rebalance timing after a serialized paper checkpoint", () => {
  const panel = panelFromReturns(Object.fromEntries(Array.from({ length: 8 }, (_, i) => [String(i), noise(180, 0.02, i + 1)])));
  const params = { beta: { volWindow: 30, corrWindow: 30, corrOverlap: 1, minObservations: 20 }, minUniverseSize: 4, minHistoryBars: 30, minDollarVolume: 0, rebalanceEvery: 20 };
  const config = { initialCapital: 100_000, feeBps: 5, slippageBps: 10 };
  const full = runCrossMarketBacktest(createBabStrategy(panel, params), panel, config);
  const first = runCrossMarketBacktest(createBabStrategy(panel, params), panel, { ...config, endIndex: 76, finalize: false });
  const second = runCrossMarketBacktest(createBabStrategy(panel, params), panel, { ...config, initialState: JSON.parse(JSON.stringify(first.checkpoint)) });
  expect(second.rebalances).toEqual(full.rebalances);
  expect(second.equityCurve).toEqual(full.equityCurve);
  expect(second.metrics).toEqual(full.metrics);
});
