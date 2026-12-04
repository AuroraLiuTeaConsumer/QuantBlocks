import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readSummary, summarizeBacktestLog, SUMMARY_VERSION } from "@/lib/backtest/summary";
import { enrichStrategies } from "@/lib/portfolio/enrich";

const curve = Array.from({ length: 500 }, (_, i) => ({ time: new Date(i * 3600_000).toISOString(), equity: 10_000 + i }));
const split = {
  trainFraction: 0.7,
  splitTime: curve[350].time,
  train: { metrics: { sharpe: 1.2 }, tradeCount: 40 },
  test: { metrics: { sharpe: 0.9 }, tradeCount: 20 },
};

describe("backtest summary", () => {
  it("keeps a short sparkline with the first and last equity", () => {
    const s = summarizeBacktestLog({ equityCurve: curve, split });
    expect(s.v).toBe(SUMMARY_VERSION);
    expect(s.spark).toHaveLength(24);
    expect(s.spark[0]).toBe(10_000);
    expect(s.spark.at(-1)).toBe(10_499);
    expect(s.oos?.isSharpe).toBe(1.2);
    expect(s.oos?.oosSharpe).toBe(0.9);
  });

  it("ignores missing or other-version summaries", () => {
    expect(readSummary(null)).toBeNull();
    expect(readSummary({ v: SUMMARY_VERSION + 1, spark: [] })).toBeNull();
    expect(readSummary(summarizeBacktestLog({ equityCurve: curve }))).not.toBeNull();
  });

  it("lists the same metrics from a stored summary as from the full log", () => {
    const strategy = { id: "s1", name: "S", description: null, instrument: "BTC-PERP", timeframe: "1h", nodes: [], createdAt: new Date(0), updatedAt: new Date(0) };
    const metrics = { totalReturnPct: 4.99, winRate: 0.5, maxDrawdownPct: 3, sharpe: 1.1, numberOfTrades: 60 };
    const log = { equityCurve: curve, split };
    const common = { strategies: [strategy], sessions: [], paperTradesBySession: new Map() };
    const fromLog = enrichStrategies({ ...common, backtests: [{ strategyId: "s1", metrics, log, createdAt: new Date(0) }] });
    const fromSummary = enrichStrategies({
      ...common,
      backtests: [{ strategyId: "s1", metrics, summary: summarizeBacktestLog(log), createdAt: new Date(0) }],
    });
    expect(fromSummary).toEqual(fromLog);
    expect(fromSummary[0].spark).toHaveLength(24);
  });
});

describe("strategies list route", () => {
  it("never reads full backtest logs in its list query", () => {
    // Each log can be several MB; reading all of them made the list take seconds
    // and blocked every other request on the server.
    const source = readFileSync(path.join(process.cwd(), "src/app/api/strategies/route.ts"), "utf8");
    const list = source.slice(source.indexOf("prisma.backtestRun.findMany({"));
    const query = list.slice(0, list.indexOf("}),"));
    expect(query).toMatch(/select:\s*\{[^}]*summary: true/);
    expect(query).not.toMatch(/log:\s*true/);
  });
});

const repo = vi.hoisted(() => ({
  getCandleCoverage: vi.fn(),
  getFundingRateCoverage: vi.fn(async () => []),
  getOpenInterestCoverage: vi.fn(async () => []),
  getLiquidationCoverage: vi.fn(async () => []),
  getLongShortRatioCoverage: vi.fn(async () => []),
}));
vi.mock("@/lib/market-data/storage/timescale.repo", () => ({ getTimescaleRepo: () => repo }));

describe("coverage snapshot cache", () => {
  beforeEach(async () => {
    (await import("@/lib/market-data/coverage-cache")).resetCoverageCache();
    repo.getCandleCoverage.mockReset();
  });

  it("shares one count between concurrent requests", async () => {
    const { getCoverageSnapshot } = await import("@/lib/market-data/coverage-cache");
    repo.getCandleCoverage.mockResolvedValue([]);
    const [a, b] = await Promise.all([getCoverageSnapshot(), getCoverageSnapshot()]);
    expect(a).toBe(b);
    expect(repo.getCandleCoverage).toHaveBeenCalledTimes(1);
  });

  it("serves the cached snapshot and recounts in the background once stale", async () => {
    const { getCoverageSnapshot, COVERAGE_FRESH_MS } = await import("@/lib/market-data/coverage-cache");
    repo.getCandleCoverage.mockResolvedValueOnce([{ barCount: 1 }]).mockResolvedValueOnce([{ barCount: 2 }]);
    const first = await getCoverageSnapshot();
    expect(await getCoverageSnapshot()).toBe(first);
    expect(repo.getCandleCoverage).toHaveBeenCalledTimes(1);

    const later = first.computedAt.getTime() + COVERAGE_FRESH_MS + 1;
    expect(await getCoverageSnapshot(later)).toBe(first);
    await vi.waitFor(() => expect(repo.getCandleCoverage).toHaveBeenCalledTimes(2));
    await vi.waitFor(async () => expect((await getCoverageSnapshot(later)).candles).toEqual([{ barCount: 2 }]));
  });
});
