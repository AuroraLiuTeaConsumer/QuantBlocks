import "../server/jobs/load-env";
import assert from "node:assert/strict";
import { it, vi } from "vitest";
import { NextRequest } from "next/server";
import type {
  CrossMarketStrategy,
  CrossMarketConfig,
  PortfolioFill,
} from "../lib/backtest/cross-market";
import type { Panel } from "../lib/backtest/panel";
import { prisma } from "../lib/prisma";
import { getTimescalePool } from "../lib/market-data/storage/timescale.client";
import { graphShape } from "../lib/strategy/cross-market/graph";
import { portfolioSource } from "../lib/strategy/cross-market/python-source";
import { POST as convert } from "../app/api/cross-market/convert/route";
import { POST as backtest } from "../app/api/strategies/[id]/backtests/route";
import { PUT } from "../app/api/strategies/[id]/route";
import { startCrossMarketPaper, advanceCrossMarketPaper } from "../lib/paper/cross-market";
import { isCrossMarketPaperState } from "../lib/paper/cross-market-state";

const trace = vi.hoisted(() => ({
  signals: [] as { time: string; weights: unknown }[],
  fills: [] as PortfolioFill[],
}));
vi.mock("../lib/backtest/cross-market", async (importOriginal) => {
  const engine = await importOriginal<typeof import("../lib/backtest/cross-market")>();
  return {
    ...engine,
    runCrossMarketBacktest(strategy: CrossMarketStrategy, panel: Panel, config: CrossMarketConfig) {
      return engine.runCrossMarketBacktest(
        {
          ...strategy,
          decide(ctx) {
            const signal = strategy.decide(ctx);
            trace.signals.push({ time: ctx.time, weights: signal?.weights ?? null });
            return signal;
          },
        },
        panel,
        { ...config, onFill: (fill) => trace.fills.push(fill) },
      );
    },
  };
});
const request = (data: unknown) =>
  new NextRequest("http://localhost/api/verify", { method: "POST", body: JSON.stringify(data) });
it.runIf(process.env.QB_VERIFY_REAL_PORTFOLIO === "1")(
  "matches closed Binance candles through saved graph, Python, backtest and paper",
  async () => {
    const pool = getTimescalePool();
    const symbols = ["BTC/USDT:USDT", "ETH/USDT:USDT"];
    const { rows } = await pool.query(
      `WITH paired AS (
    SELECT open_time FROM candles WHERE exchange='binance' AND symbol=ANY($1) AND timeframe='1m'
    AND open_time < date_trunc('minute',now()) GROUP BY open_time HAVING count(*)=2 ORDER BY open_time DESC LIMIT 5000
  ), spans AS (SELECT open_time,open_time-row_number() OVER(ORDER BY open_time)*interval '1 minute' AS grp FROM paired)
  SELECT max(open_time) AS last FROM spans GROUP BY grp HAVING count(*)>=131 ORDER BY last DESC LIMIT 1`,
      [symbols],
    );
    assert.ok(rows[0], "Need 131 consecutive closed bars for both markets");
    const last = +rows[0].last,
      first = last - 120 * 60000;
    const graph = graphShape.parse({
      nodes: [
        { id: "btc", kind: "market", symbol: symbols[0] },
        { id: "avg", kind: "indicator", indicatorId: "sma", field: "value", params: { period: 5 } },
        { id: "gt", kind: "compare", op: ">" },
        { id: "ethLong", kind: "target", symbol: symbols[1], value: 0.6 },
        { id: "btcShort", kind: "target", symbol: symbols[0], value: -0.25 },
      ].map((node, i) => ({ ...node, x: i * 100, y: 0 })),
      edges: [
        ["btc", "avg", "a"],
        ["btc", "gt", "a"],
        ["avg", "gt", "b"],
        ["gt", "ethLong", "a"],
        ["gt", "btcShort", "a"],
      ].map(([from, to, port]) => ({ from, to, port })),
    });
    const code = portfolioSource(graph);
    const edited = code.replace('"value":0.6', '"value":0.4');
    const converted = await convert(request({ code: edited }));
    assert.equal(converted.status, 200);
    const restored = (await converted.json()).graph;
    assert.equal(restored.nodes.find((n: { id: string }) => n.id === "ethLong").value, 0.4);
    assert.equal(portfolioSource(restored).includes('"value":0.4'), true);
    const settings = {
      rebalanceEvery: 2,
      minUniverseSize: 2,
      maxGrossLeverage: 1,
      maxWeightPerAsset: 1,
      warmupBars: 0,
    };
    const universe = { symbols, exchange: "binance", timeframe: "1m", minBars: 10, minCoverage: 1 };
    const options = { initialCapital: 100000, feeBps: 5, slippageBps: 10, includeFunding: true };
    const strategy = await prisma.strategy.create({
      data: {
        name: "Cross-market release verification",
        language: "cross_market",
        nodes: [],
        edges: [],
      },
    });
    const ctx = { params: Promise.resolve({ id: strategy.id }) };
    let reference: unknown;
    try {
      for (const [kind, params] of [
        ["graph-portfolio", { graph: restored, ...settings }],
        ["python-portfolio", { code: edited, ...settings }],
      ] as const) {
        const update = await PUT(request({ crossMarketKind: kind, params, universe }), ctx);
        assert.equal(update.status, 200, await update.text());
        trace.signals.length = trace.fills.length = 0;
        const response = await backtest(
          request({ ...options, startTime: new Date(first), endTime: new Date(last + 60000) }),
          ctx,
        );
        const run = await response.json();
        assert.equal(response.status, 201, JSON.stringify(run.error));
        const expected = structuredClone(trace);
        assert.equal(expected.signals.length, 120);
        assert.ok(expected.fills.length > 4);
        if (reference) assert.deepEqual(expected, reference);
        else reference = expected;
        trace.signals.length = trace.fills.length = 0;
        let session = await startCrossMarketPaper(strategy.id, {
          ...options,
          replayFrom: new Date(first).toISOString(),
        });
        for (let i = 0; i < 24; i++) session = (await advanceCrossMarketPaper(session.id))!;
        assert.equal(+session.barCursor!, last);
        session = (await advanceCrossMarketPaper(session.id, true))!;
        const state = session.engineState;
        assert.ok(isCrossMarketPaperState(state));
        // A live session also computes a pending decision at the final close.
        assert.deepEqual(
          trace.signals.filter((s) => Date.parse(s.time) < last),
          expected.signals,
        );
        assert.deepEqual(trace.fills, expected.fills);
        assert.deepEqual(state.checkpoint.equityCurve, run.log.equityCurve);
        assert.deepEqual(state.costs, run.log.crossMarket.costs);
        process.stdout.write(
          JSON.stringify({
            kind,
            from: new Date(first),
            to: new Date(last),
            bars: 121,
            signals: expected.signals.filter((s) => s.weights !== null).length,
            fills: trace.fills.length,
            trades: state.checkpoint.trades.length,
            costs: state.costs,
          }) + "\n",
        );
      }
    } finally {
      await prisma.strategy.delete({ where: { id: strategy.id } });
      await prisma.$disconnect();
      await pool.end();
    }
  },
  180000,
);
