import { describe, it, expect } from "vitest";
import {
  runCrossMarketBacktest,
  DEFAULT_CROSS_MARKET_CONFIG,
} from "../lib/backtest/cross-market";
import type {
  CrossMarketStrategy,
  TargetPortfolio,
} from "../lib/backtest/cross-market";
import {
  closeAt,
  returnAt,
  equalWeightMarketReturns,
  indexFromReturns,
} from "../lib/backtest/panel";
import type { Panel, PanelSeries } from "../lib/backtest/panel";
import type { Candle } from "../lib/backtest/backtest";
import type { FundingRate } from "../lib/market-data/types";

// ─── Panel builders ──────────────────────────────────────────────────────────

const DAY = 86_400_000;

function timeline(bars: number, startMs = Date.UTC(2026, 0, 1)): string[] {
  return Array.from({ length: bars }, (_, i) => new Date(startMs + i * DAY).toISOString());
}

/**
 * Build a panel from per-symbol close arrays. `null` is a genuine hole; open
 * equals the previous close unless `openEqualsClose` is set, which keeps the
 * arithmetic in fill tests trivial.
 */
function makePanel(
  closes: Record<string, (number | null)[]>,
  opts: { openEqualsClose?: boolean } = {},
): Panel {
  const symbols = Object.keys(closes);
  const length = Math.max(...symbols.map((s) => closes[s].length));
  const times = timeline(length);
  const series: Record<string, PanelSeries> = {};

  for (const symbol of symbols) {
    const bars: (Candle | null)[] = [];
    let prev: number | null = null;
    for (let i = 0; i < length; i++) {
      const close = closes[symbol][i] ?? null;
      if (close == null) {
        bars.push(null);
        continue;
      }
      const open = opts.openEqualsClose ? close : (prev ?? close);
      bars.push({
        time: times[i],
        open,
        high: Math.max(open, close),
        low: Math.min(open, close),
        close,
        volume: 1_000_000,
      });
      prev = close;
    }

    const present = bars.map((b, i) => (b ? i : -1)).filter((i) => i >= 0);
    series[symbol] = {
      symbol,
      bars,
      firstBarIndex: present[0] ?? -1,
      lastBarIndex: present[present.length - 1] ?? -1,
      coverage: present.length > 0 ? present.length / (present[present.length - 1] - present[0] + 1) : 0,
      barCount: present.length,
    };
  }

  return {
    exchange: "binance",
    timeframe: "1d",
    timeframeMs: DAY,
    timeline: times,
    symbols,
    series,
  };
}

/** A strategy that holds one fixed book from the first scorable bar onward. */
function fixedWeights(
  weights: Record<string, number>,
  warmupBars = 0,
): CrossMarketStrategy {
  let done = false;
  return {
    name: "fixed",
    warmupBars,
    decide() {
      if (done) return null;
      done = true;
      return { weights };
    },
  };
}

const NO_COST = { ...DEFAULT_CROSS_MARKET_CONFIG, feeBps: 0, slippageBps: 0 };

// ─── Panel helpers ───────────────────────────────────────────────────────────

describe("panel helpers", () => {
  it("aligns symbols by timestamp, not by array position", () => {
    // B lists two bars later than A. Slot 2 must be A's third bar and B's first.
    const panel = makePanel({
      A: [10, 11, 12, 13],
      B: [null, null, 100, 110],
    });

    expect(closeAt(panel, "A", 2)).toBe(12);
    expect(closeAt(panel, "B", 2)).toBe(100);
    expect(closeAt(panel, "B", 0)).toBeNull();
    expect(panel.series.B.firstBarIndex).toBe(2);
  });

  it("never synthesises a return across a hole", () => {
    const panel = makePanel({ A: [10, null, 20] });

    // 10 → 20 across a missing bar is not a one-period return.
    expect(returnAt(panel, "A", 1)).toBeNull();
    expect(returnAt(panel, "A", 2)).toBeNull();
  });

  it("requires a minimum breadth before reporting a market return", () => {
    const panel = makePanel({
      A: [10, 11],
      B: [20, 22],
    });

    expect(equalWeightMarketReturns(panel, 3)[1]).toBeNull();
    // Both assets rose 10%, so the equal-weight market return is 10%.
    expect(equalWeightMarketReturns(panel, 2)[1]).toBeCloseTo(0.1, 10);
  });

  it("compounds a return series into a price index", () => {
    const panel = makePanel({ A: [10, 11, 12.1] });
    const index = indexFromReturns(panel, equalWeightMarketReturns(panel, 1), 100);

    expect(index[0].close).toBeCloseTo(100, 10);
    expect(index[1].close).toBeCloseTo(110, 10);
    expect(index[2].close).toBeCloseTo(121, 8);
  });
});

// ─── Execution model ─────────────────────────────────────────────────────────

describe("cross-market execution", () => {
  it("fills at the next bar's open, never at the decision bar's close", () => {
    // Decision is made on slot 0 (close 100). Slot 1 opens at 200 — a fill at
    // the decision close would buy at 100 and show an instant profit.
    const panel: Panel = makePanel({ A: [100, 100, 100] });
    panel.series.A.bars[1] = {
      time: panel.timeline[1],
      open: 200,
      high: 200,
      low: 100,
      close: 100,
      volume: 1,
    };

    const result = runCrossMarketBacktest(fixedWeights({ A: 1 }), panel, {
      ...NO_COST,
      initialCapital: 10_000,
    });

    // Bought 50 units at 200, marked back to 100 → equity 10_000 - 50*100.
    const atFill = result.equityCurve[1].equity;
    expect(atFill).toBeCloseTo(5_000, 6);
  });

  it("tracks a long position's PnL from the fill price", () => {
    const panel = makePanel({ A: [100, 100, 150] }, { openEqualsClose: true });

    const result = runCrossMarketBacktest(fixedWeights({ A: 1 }), panel, {
      ...NO_COST,
      initialCapital: 10_000,
    });

    // Filled at slot 1's open of 100 with full equity, so a 50% rise in the
    // instrument is a 50% rise in equity.
    expect(result.equityCurve.at(-1)!.equity).toBeCloseTo(15_000, 4);
    expect(result.metrics.totalReturnPct).toBeCloseTo(50, 2);
  });

  it("makes money on a short when the instrument falls", () => {
    const panel = makePanel({ A: [100, 100, 50] }, { openEqualsClose: true });

    const result = runCrossMarketBacktest(fixedWeights({ A: -1 }), panel, {
      ...NO_COST,
      initialCapital: 10_000,
    });

    expect(result.equityCurve.at(-1)!.equity).toBeCloseTo(15_000, 4);
  });

  it("charges fees and moves every fill against the trade", () => {
    const panel = makePanel({ A: [100, 100, 100] }, { openEqualsClose: true });

    const free = runCrossMarketBacktest(fixedWeights({ A: 1 }), panel, {
      ...NO_COST,
      initialCapital: 10_000,
    });
    const costly = runCrossMarketBacktest(fixedWeights({ A: 1 }), panel, {
      ...NO_COST,
      initialCapital: 10_000,
      feeBps: 10,
      slippageBps: 20,
    });

    expect(free.equityCurve.at(-1)!.equity).toBeGreaterThan(
      costly.equityCurve.at(-1)!.equity,
    );
    expect(costly.costs.feesPaid).toBeGreaterThan(0);
  });

  it("scales a leveraged long/short target to the unborrowed portfolio budget", () => {
    const panel = makePanel({ A: [100, 100, 100], B: [50, 50, 50] }, { openEqualsClose: true });

    const result = runCrossMarketBacktest(fixedWeights({ A: 1.5, B: -1 }), panel, {
      ...NO_COST,
      initialCapital: 10_000,
    });

    // Preserve the 3:2 leg ratio within one unit of total gross exposure.
    expect(result.exposure.maxGrossLeverage).toBeCloseTo(1, 8);
    expect(result.rebalances[0].filledWeights).toEqual({ A: 0.6, B: -0.4 });
  });

  it("charges funding to the long and pays it to the short", () => {
    const panel = makePanel({ A: [100, 100, 100] }, { openEqualsClose: true });
    const fundingTime = new Date(panel.timeline[1]);
    const rates: Record<string, FundingRate[]> = {
      A: [
        {
          exchange: "binance",
          symbol: "A",
          fundingTime,
          fundingRate: 0.001, // 10 bps: longs pay
          markPrice: 100,
        },
      ],
    };

    const long = runCrossMarketBacktest(fixedWeights({ A: 1 }), panel, {
      ...NO_COST,
      initialCapital: 10_000,
      fundingRates: rates,
    });
    const short = runCrossMarketBacktest(fixedWeights({ A: -1 }), panel, {
      ...NO_COST,
      initialCapital: 10_000,
      fundingRates: rates,
    });

    expect(long.costs.fundingPaid).toBeCloseTo(10, 4); // 10 bps of 10_000
    expect(short.costs.fundingPaid).toBeCloseTo(-10, 4);
    expect(long.equityCurve.at(-1)!.equity).toBeLessThan(10_000);
    expect(short.equityCurve.at(-1)!.equity).toBeGreaterThan(10_000);
  });

  it("holds a position it cannot trade and reports the symbol as skipped", () => {
    // B has no bar at slot 1, so the order for it cannot be filled there.
    const panel = makePanel({
      A: [100, 100, 100],
      B: [50, null, 60],
    }, { openEqualsClose: true });

    const result = runCrossMarketBacktest(fixedWeights({ A: 0.5, B: 0.5 }), panel, {
      ...NO_COST,
      initialCapital: 10_000,
    });

    expect(result.rebalances[0].skipped).toContain("B");
    expect(result.rebalances[0].filledWeights.A).toBeCloseTo(0.5, 6);
    expect(result.rebalances[0].filledWeights.B).toBeUndefined();
  });

  it("closes a position when its instrument stops trading", () => {
    // B's series ends at slot 1; the position must be retired there, not
    // carried to the end of the run at a stale price.
    const panel = makePanel({
      A: [100, 100, 100, 100],
      B: [50, 50, null, null],
    }, { openEqualsClose: true });

    const result = runCrossMarketBacktest(fixedWeights({ A: 0.5, B: 0.5 }), panel, {
      ...NO_COST,
      initialCapital: 10_000,
    });

    expect(result.warnings.some((w) => w.includes("B"))).toBe(true);
    const bTrade = result.trades.find((t) => t.reasonOpen.includes("B"));
    expect(bTrade).toBeDefined();
    expect(bTrade!.exitTime).toBe(panel.timeline[2]);
  });

  it("records one trade per position episode, flat to flat", () => {
    const panel = makePanel({ A: [100, 100, 120, 120, 120] }, { openEqualsClose: true });

    let bar = 0;
    const strategy: CrossMarketStrategy = {
      name: "inout",
      warmupBars: 0,
      decide(): TargetPortfolio | null {
        bar++;
        if (bar === 1) return { weights: { A: 1 } }; // fills slot 1 at 100
        if (bar === 3) return { weights: {} }; // fills slot 3 at 120
        return null;
      },
    };

    const result = runCrossMarketBacktest(strategy, panel, {
      ...NO_COST,
      initialCapital: 10_000,
    });

    expect(result.trades).toHaveLength(1);
    expect(result.trades[0].side).toBe("long");
    expect(result.trades[0].entryPrice).toBeCloseTo(100, 6);
    expect(result.trades[0].exitPrice).toBeCloseTo(120, 6);
    expect(result.trades[0].pnl).toBeCloseTo(2_000, 2);
  });

  it("splits a long-to-short flip into two episodes", () => {
    const panel = makePanel({ A: [100, 100, 100, 100] }, { openEqualsClose: true });

    let bar = 0;
    const strategy: CrossMarketStrategy = {
      name: "flip",
      warmupBars: 0,
      decide() {
        bar++;
        if (bar === 1) return { weights: { A: 1 } };
        if (bar === 2) return { weights: { A: -1 } };
        return null;
      },
    };

    const result = runCrossMarketBacktest(strategy, panel, {
      ...NO_COST,
      initialCapital: 10_000,
    });

    expect(result.trades).toHaveLength(2);
    expect(result.trades[0].side).toBe("long");
    expect(result.trades[1].side).toBe("short");
  });

  it("scores from the strategy's warmup, leaving earlier bars out of the curve", () => {
    const panel = makePanel({ A: Array.from({ length: 10 }, () => 100) });

    const result = runCrossMarketBacktest(fixedWeights({ A: 1 }, 4), panel, NO_COST);

    expect(result.equityCurve).toHaveLength(6);
    expect(result.scoredFrom).toBe(panel.timeline[4]);
  });

  it("refuses to run when the window is shorter than the warmup", () => {
    const panel = makePanel({ A: [100, 100, 100] });

    expect(() => runCrossMarketBacktest(fixedWeights({ A: 1 }, 50), panel, NO_COST)).toThrow(
      /warmup|widen the date range/i,
    );
  });

  it("benchmarks against the equal-weight universe, not one instrument", () => {
    // A doubles, B halves: the equal-weight index is roughly flat while a
    // BTC-style single-asset benchmark would read +100%.
    const panel = makePanel(
      { A: [100, 100, 200], B: [100, 100, 50] },
      { openEqualsClose: true },
    );

    const result = runCrossMarketBacktest(fixedWeights({ A: 0.5, B: 0.5 }), panel, NO_COST);

    expect(result.benchmark.length).toBe(result.equityCurve.length);
    expect(result.metrics.benchmarkReturnPct).toBeCloseTo(25, 0); // mean of +100% and -50%
  });
});

// Paper replay must use exactly the same accounting, including queued fills.
import { getCrossMarketStrategy } from "../lib/strategy/cross-market/registry";

describe("cross-market paper checkpoints", () => {
  const panel = makePanel({ A: [100, 102, 98, 108, 110, 105, 112, 115], B: [50, 49, 51, 53, 50, 54, 56, 55] });
  const definition = getCrossMarketStrategy("equal-weight");
  const params = { rebalanceEvery: 2, maxGrossLeverage: 1.5 };
  const config = { initialCapital: 10_000, feeBps: 5, slippageBps: 10, retireMissing: false,
    fundingRates: { A: [2, 4, 6].map(i => ({ exchange: "binance" as const, symbol: "A", fundingTime: new Date(panel.timeline[i]), fundingRate: 0.001, markPrice: 100 })) },
  };

  it("serializes across polls with identical fills, costs and equity to a backtest", () => {
    const full = runCrossMarketBacktest(definition.create(panel, params), panel, config);
    let partial = runCrossMarketBacktest(definition.create(panel, params), panel, { ...config, endIndex: 2, finalize: false });
    expect(partial.openPositions).toHaveLength(2);
    const original = JSON.stringify(partial.checkpoint);
    partial = runCrossMarketBacktest(definition.create(panel, params), panel, { ...config, endIndex: 4, finalize: false, initialState: JSON.parse(original) });
    const final = runCrossMarketBacktest(definition.create(panel, params), panel, { ...config, initialState: JSON.parse(JSON.stringify(partial.checkpoint)) });
    expect(final.trades).toEqual(full.trades);
    expect(final.equityCurve).toEqual(full.equityCurve);
    expect(final.costs).toEqual(full.costs);
    expect(final.metrics).toEqual(full.metrics);
    expect(final.rebalances).toEqual(full.rebalances);
    expect(final.openPositions).toHaveLength(0);
  });

  it("keeps the final decision pending until the NEXT poll's bar open", () => {
    const first = runCrossMarketBacktest(definition.create(panel, params), panel, { ...config, endIndex: 1, finalize: false });
    expect(first.openPositions).toHaveLength(0);
    expect(first.checkpoint.pendingWeights).not.toBeNull();
    const before = JSON.stringify(first.checkpoint);
    const second = runCrossMarketBacktest(definition.create(panel, params), panel, { ...config, endIndex: 2, finalize: false, initialState: first.checkpoint });
    expect(second.openPositions).toHaveLength(2);
    expect(second.rebalances[0].time).toBe(panel.timeline[2]);
    expect(JSON.stringify(first.checkpoint)).toBe(before);
  });

  it("stops at the current cursor, closes positions once and charges exit costs", () => {
    const partial = runCrossMarketBacktest(definition.create(panel, params), panel, { ...config, endIndex: 4, finalize: false });
    const closed = runCrossMarketBacktest(definition.create(panel, params), panel, { ...config, endIndex: 4, initialState: partial.checkpoint });
    const full = runCrossMarketBacktest(definition.create(panel, params), panel, { ...config, endIndex: 4 });
    expect(closed.equityCurve).toEqual(full.equityCurve);
    expect(closed.costs).toEqual(full.costs);
    expect(closed.openPositions).toHaveLength(0);
    expect(closed.costs.feesPaid).toBeGreaterThan(partial.costs.feesPaid);
  });

  it("does not liquidate a paper position when a symbol's next candle is missing", () => {
    const missing = makePanel({ A: [100, 100, 100, null], B: [50, 50, 50, 51] });
    const r = runCrossMarketBacktest(definition.create(missing, { rebalanceEvery: 20 }), missing, { ...config, finalize: false });
    expect(r.openPositions.map(p => p.symbol)).toEqual(["A", "B"]);
    expect(r.warnings).toHaveLength(0);
  });
});

it("liquidates a short book at maintenance before the intrabar high", () => {
  // Even a fully collateralized short can go bankrupt when prices more than double.
  const panel = makePanel({ A: [100, 100, 400], B: [100, 100, 400] });
  const result = runCrossMarketBacktest(fixedWeights({ A: -0.5, B: -0.5 }), panel, {
    initialCapital: 10_000, feeBps: 5, slippageBps: 10, finalize: false,
  });
  expect(result.metrics.totalReturnPct).toBeGreaterThan(-100);
  expect(result.trades.every(t => t.reasonClose?.startsWith("Margin liquidation"))).toBe(true);
  expect(result.openPositions).toHaveLength(0);
  expect(result.trades).toHaveLength(2);
});

describe("account risk controls",()=>{
 it("stops a position using entry equity and signed quantity",()=>{
  const panel=makePanel({A:[100,100,90,90,90]});
  const result=runCrossMarketBacktest(fixedWeights({A:0.5}),panel,{...NO_COST,initialCapital:10000,accountRules:{entryRiskPct:1}});
  expect(result.trades[0]).toMatchObject({exitPrice:98,pnl:-100,reasonClose:"Entry equity stop (A)"});
 });
 it("resumes a drawdown liquidation at the next open without reopening",()=>{
   const panel=makePanel({A:[100,100,96,97,105]});
   const strategy:CrossMarketStrategy={name:"always",warmupBars:0,decide:()=>({weights:{A:1}})};
   const opts={...NO_COST,initialCapital:10000,accountRules:{maxDrawdownPct:3},finalize:false};
   const first=runCrossMarketBacktest(strategy,panel,{...opts,endIndex:2});
   expect(first.checkpoint.accountHalted).toBe(true);
   const resumed=runCrossMarketBacktest(strategy,panel,{...opts,initialState:JSON.parse(JSON.stringify(first.checkpoint))});
   const full=runCrossMarketBacktest(strategy,panel,opts);
   expect(resumed.trades).toEqual(full.trades);
   expect(resumed.openPositions).toEqual([]);
   expect(full.trades[0].exitPrice).toBe(96);
 });
});

it("resumes a 2x long/short portfolio and liquidates on a gap before rebalancing", () => {
  const panel = makePanel({ A: [100,100,45], B: [100,100,155] }, {openEqualsClose:true});
  const strategy = fixedWeights({A:1, B:-1});
  const config = {...NO_COST,initialCapital:10_000,accountRules:{leverage:2},finalize:false};
  const first = runCrossMarketBacktest(strategy,panel,{...config,endIndex:1});
  expect(first.checkpoint.account).toMatchObject({grossExposure:20000,initialMargin:10000,availableMargin:0,maintenanceMargin:100});
  const resumed = runCrossMarketBacktest(strategy,panel,{...config,initialState:first.checkpoint});
  expect(resumed.checkpoint.accountHalted).toBe(true);
  expect(resumed.openPositions).toEqual([]);
  expect(resumed.trades.map(t => t.exitPrice)).toEqual([45,155]);
  const whole = runCrossMarketBacktest(fixedWeights({A:1,B:-1}),panel,config);
  expect(resumed.trades).toEqual(whole.trades);
});
