import { describe, it, expect } from "vitest";
import type { Panel, PanelSeries } from "../lib/backtest/panel";
import type { Candle } from "../lib/backtest/backtest";
import {
  createCustomPortfolio,
  DEFAULT_CUSTOM_PORTFOLIO,
  customPortfolioSchema,
  factorValue,
} from "../lib/strategy/cross-market/custom";
import { runCrossMarketBacktest } from "../lib/backtest/cross-market";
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
      coverage:
        present.length > 0 ? present.length / (present[present.length - 1] - present[0] + 1) : 0,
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

const p = {
  ...DEFAULT_CUSTOM_PORTFOLIO,
  ranking: { metric: "momentum" as const, window: 2, order: "highest" as const },
  rebalanceEvery: 2,
  longCount: 1,
  shortCount: 1,
};
const panel = () =>
  makePanel({
    A: [100, 110, 120, 130, 140, 150, 160, 170],
    B: [100, 90, 80, 70, 60, 50, 40, 30],
    C: [100, 101, 102, 103, 104, 105, 106, 107],
  });
function decide(raw = p, data = panel(), index = 3) {
  return createCustomPortfolio(data, raw).decide({
    panel: data,
    index,
    time: data.timeline[index],
    positions: {},
    equity: 10000,
    tradable: data.symbols,
  });
}
describe("custom portfolio", () => {
  it("ranks disjoint long and short baskets with capped weights", () => {
    expect(decide()?.weights).toEqual({ A: 0.5, B: -0.5 });
  });
  it("holds cash when filters cannot fill the baskets", () => {
    expect(
      decide({ ...p, filters: [{ metric: "momentum", window: 2, comparator: ">", threshold: 0 }] })
        ?.weights,
    ).toEqual({ A: 0.5, C: -0.5 });
    expect(decide({ ...p, longCount: 3 })?.weights).toEqual({});
  });
  it("uses only closed history and rejects holes", () => {
    const data = panel();
    const before = decide(p, data);
    data.series.A.bars[7]!.close = 1;
    expect(decide(p, data)).toEqual(before);
    data.series.A.bars[2] = null;
    expect(factorValue(data, "A", 3, p.ranking)).toBeNull();
  });
  it("restores rebalance timing and portfolio accounting exactly", () => {
    const data = panel();
    const config = { initialCapital: 10000, feeBps: 5, slippageBps: 10, finalize: false };
    const full = runCrossMarketBacktest(createCustomPortfolio(data, p), data, config);
    const first = runCrossMarketBacktest(createCustomPortfolio(data, p), data, {
      ...config,
      endIndex: 4,
    });
    const resumed = runCrossMarketBacktest(createCustomPortfolio(data, p), data, {
      ...config,
      initialState: JSON.parse(JSON.stringify(first.checkpoint)),
    });
    expect(resumed.checkpoint).toEqual(full.checkpoint);
    expect(resumed.openPositions).toEqual(full.openPositions);
  });
  it("rejects unsupported fields and invalid allocations", () => {
    expect(customPortfolioSchema.safeParse({ ...p, code: "execute()" }).success).toBe(false);
    expect(customPortfolioSchema.safeParse({ ...p, longCount: 0, shortCount: 0 }).success).toBe(
      false,
    );
    expect(customPortfolioSchema.safeParse({ ...p, maxGrossLeverage: Infinity }).success).toBe(
      false,
    );
  });
});
