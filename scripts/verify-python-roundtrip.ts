import "./../src/server/jobs/load-env";
import { NextRequest } from "next/server";
import { prisma } from "../src/lib/prisma";
import { PUT } from "../src/app/api/strategies/[id]/route";
import { POST as backtest } from "../src/app/api/strategies/[id]/backtests/route";
import { advanceSession } from "../src/lib/paper/advance";
import assert from "node:assert/strict";
import { getTimescalePool } from "../src/lib/market-data/storage/timescale.client";
import { graphToPython, pythonToGraph } from "../src/lib/strategy/python-source";
import { ruleSignals } from "../src/lib/python/rule-signals";
import { createInitialState, compileGraph, step } from "../src/lib/strategy/engine";
import { runBacktest, runSignalBacktest } from "../src/lib/backtest/backtest";
import { StrategyGraphSchema } from "../src/lib/strategy/graphTypes";

async function main() {
  const pool = getTimescalePool();
  try {
    const { rows } = await pool.query(
      "SELECT open_time,open,high,low,close,volume FROM candles WHERE exchange='binance' AND symbol='BTC/USDT:USDT' AND timeframe='1m' ORDER BY open_time DESC LIMIT 12000",
    );
    const candles = [];
    for (const row of rows) {
      if (candles.length && Date.parse(candles.at(-1)!.time) - Number(row.open_time) !== 60000) {
        if (candles.length >= 100) break;
        candles.length = 0;
      }
      candles.push({ ...row, time: row.open_time.toISOString() });
      if (candles.length === 1000) break;
    }
    candles.reverse();
    assert.ok(candles.length >= 100);
    const graph = StrategyGraphSchema.parse({
      nodes: [
        ["r", "rsi", { period: 7 }],
        ["mid", "constant", { value: 50 }],
        ["up", "cross", { direction: "crossUp" }],
        ["down", "cross", { direction: "crossDown" }],
        ["entry", "open_position", { qty: 0.01, side: "long" }],
        ["exit", "close_position", {}],
        ["risk", "set_risk", { slPct: 1, tpPct: 2 }],
      ].map(([id, type, data], i) => ({ id, type, data, position: { x: i * 100, y: 0 } })),
      edges: [
        ["r", "up", "a"],
        ["mid", "up", "b"],
        ["r", "down", "a"],
        ["mid", "down", "b"],
        ["up", "entry"],
        ["up", "risk"],
        ["down", "exit"],
      ].map(([source, target, targetHandle], i) => ({ id: "e" + i, source, target, targetHandle })),
    });
    const source = graphToPython(graph),
      imported = pythonToGraph(source);
    assert.deepEqual(imported, JSON.parse(JSON.stringify(graph)));
    assert.equal(pythonToGraph(source + "print('custom')"), null);
    const edited = pythonToGraph(source.replace('"value":50', '"value":55'));
    assert.ok(edited);
    assert.match(graphToPython(edited), /"value":55/);
    const baseline = compileGraph(graph);
    assert.ok(baseline.ok);
    let state = createInitialState();
    const expected = candles.map((b) => {
      const r = step(baseline.value, { ...b, timeSec: Date.parse(b.time) / 1000 }, state);
      state = r.state;
      return r.actions;
    });
    const python = await ruleSignals(imported!, candles);
    assert.deepEqual(python.actions, expected);
    const original = runBacktest(graph, candles),
      roundtrip = runSignalBacktest(python.actions, candles);
    assert.ok(original.trades.length > 0);
    assert.deepEqual(roundtrip.trades, original.trades);
    assert.deepEqual(roundtrip.equityCurve, original.equityCurve);
    let resume = createInitialState();
    const chunks = [];
    for (let i = 0; i < candles.length; i += 73) {
      const r = await ruleSignals(imported!, candles.slice(i, i + 73), 60000, resume);
      chunks.push(...r.actions);
      resume = { ...resume, indicators: r.indicators, nodeValues: r.last };
    }
    assert.deepEqual(chunks, expected);
    const fixture = await prisma.strategy.create({
      data: { name: "round-trip verification", timeframe: "1m", nodes: [], edges: [] },
    });
    const context = { params: Promise.resolve({ id: fixture.id }) };
    function req(body: unknown) {
      return new NextRequest("http://localhost/api/verify", {
        method: "POST",
        body: JSON.stringify(body),
      });
    }
    try {
      for (const patch of [
        { ...graph, language: "graph" },
        { pythonCode: source, language: "python" },
      ]) {
        const saved = await PUT(req(patch), context);
        assert.equal(saved.status, 200);
        const strategy = await saved.json();
        assert.equal(strategy.pythonCode, source);
        const response = await backtest(
          req({
            startTime: candles[0].time,
            endTime: new Date(Date.parse(candles.at(-1)!.time) + 60000).toISOString(),
            split: false,
          }),
          context,
        );
        const result = await response.json();
        assert.ok(response.ok, JSON.stringify(result).slice(0, 400));
      }
      const runs = await prisma.backtestRun.findMany({
        where: { strategyId: fixture.id },
        include: { trades: { orderBy: { entryTime: "asc" } } },
      });
      assert.equal(runs.length, 2);
      assert.ok(runs[0].trades.length > 0);
      const fills = (r: (typeof runs)[number]) =>
        r.trades.map((t) => [
          t.entryTime,
          t.exitTime,
          t.entryPrice,
          t.exitPrice,
          t.side,
          t.qty,
          t.pnl,
        ]);
      assert.deepEqual(fills(runs[0]), fills(runs[1]));
      const session = await prisma.paperSession.create({
        data: {
          strategyId: fixture.id,
          timeframe: "1m",
          status: "running",
          mode: "poll",
          barCursor: new Date(Date.parse(candles[0].time) - 60000),
        },
      });
      for (let i = 0; i < candles.length; i += 73) {
        const advanced = await advanceSession(
          session.id,
          candles.slice(i, i + 73).map((b) => ({ ...b, openTime: new Date(b.time) })),
        );
        assert.equal(advanced.kind, "advanced");
      }
      const paper = await prisma.paperTrade.findMany({
        where: { sessionId: session.id },
        orderBy: { entryTime: "asc" },
      });
      assert.ok(paper.length > 0);
      const zeroCost = runSignalBacktest(expected, candles, {
        initialCapital: 10000,
        feeBps: 0,
        slippageBps: 0,
      });
      for (const [i, t] of paper.entries()) {
        const ref = zeroCost.trades[i];
        assert.ok(ref);
        assert.equal(t.entryPrice, ref.entryPrice);
        assert.equal(t.qty, ref.qty);
        if (t.exitTime) assert.equal(t.exitPrice, ref.exitPrice);
      }
      await prisma.paperSession.update({ where: { id: session.id }, data: { status: "stopped" } });
      const opaque = "def generate_signals(bars):\n    return [None for bar in bars]\n";
      assert.equal(
        (await PUT(req({ language: "python", pythonCode: opaque }), context)).status,
        200,
      );
      assert.equal((await PUT(req({ language: "graph" }), context)).status, 422);
      assert.equal(
        (await prisma.strategy.findUniqueOrThrow({ where: { id: fixture.id } })).pythonCode,
        opaque,
      );
      console.log({
        backtestApiFills: runs[0].trades.length,
        paperFills: paper.length,
        opaqueSourcePreserved: true,
      });
    } finally {
      await prisma.strategy.delete({ where: { id: fixture.id } });
      await prisma.$disconnect();
    }
    console.log({
      bars: candles.length,
      from: candles[0].time,
      to: candles.at(-1)!.time,
      signals: expected.flat().length,
      trades: original.trades.length,
    });
  } finally {
    await pool.end();
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
