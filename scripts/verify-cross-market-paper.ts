/** Isolated application tables and deterministic BTC/ETH candle fixtures. */
import "../src/server/jobs/load-env";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

async function main() {
  const original = process.env.DATABASE_URL;
  assert(original, "DATABASE_URL is required");
  const schema = `cross_paper_verify_${randomUUID().replaceAll("-", "")}`;
  const admin = new pg.Client({ connectionString: original });
  await admin.connect();
  const marketPool = new pg.Pool({ connectionString: original, options: `-c search_path=${schema}` });
  global.__timescalePool = marketPool;
  // Keep Redis notifications out of the running workspace during reset/stop checks.
  delete process.env.REDIS_URL;
  let db: import("@prisma/client").PrismaClient | undefined;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    await admin.query(`SET search_path TO "${schema}"`);
    for (const dir of (await readdir("prisma/migrations")).sort()) {
      if (/^\d/.test(dir))
        await admin.query(
          await readFile(path.join("prisma/migrations", dir, "migration.sql"), "utf8"),
        );
    }
    await admin.query(`CREATE TABLE candles (LIKE public.candles INCLUDING DEFAULTS);
      CREATE TABLE funding_rates (LIKE public.funding_rates INCLUDING DEFAULTS);
      INSERT INTO candles (open_time,exchange,symbol,timeframe,open,high,low,close,volume)
      SELECT '2019-01-01 UTC'::timestamptz + day * interval '24 hours',
             'binance', symbol, '1d', price, price+2, price-1, price+1, 1000
      FROM generate_series(0, ('2020-11-19'::date - '2019-01-01'::date)) AS day
      CROSS JOIN (VALUES ('BTC/USDT:USDT', 10), ('ETH/USDT:USDT', 1)) AS market(symbol, slope)
      CROSS JOIN LATERAL (SELECT 100 + day * slope AS price) AS prices`);
    const url = new URL(original);
    url.searchParams.set("schema", schema);
    process.env.DATABASE_URL = url.toString();
    db = (await import("../src/lib/prisma")).prisma;
    const { startCrossMarketPaper, advanceCrossMarketPaper } =
      await import("../src/lib/paper/cross-market");
    const { toSnapshot } = await import("../src/lib/paper/engine");
    const { isCrossMarketPaperState } = await import("../src/lib/paper/cross-market-state");
    const { POST: reset } = await import("../src/app/api/paper/[sessionId]/reset/route");
    const { PUT: update } = await import("../src/app/api/strategies/[id]/route");
    const { NextRequest } = await import("next/server");
    const s = await db.strategy.create({
      data: {
        name: "isolated cross-market verification",
        nodes: [],
        edges: [],
        language: "cross_market",
        crossMarketKind: "equal-weight",
        params: { rebalanceEvery: 2 },
        universe: {
          exchange: "binance",
          timeframe: "1d",
          symbols: ["BTC/USDT:USDT", "ETH/USDT:USDT"],
          minBars: 120,
          minCoverage: 0.9,
        },
      },
    });
    const options = {
      replayFrom: "2020-10-01T00:00:00.000Z",
      initialCapital: 20_000,
      feeBps: 5,
      slippageBps: 10,
      includeFunding: true,
    };
    const starts = await Promise.all(
      Array.from({ length: 3 }, () => startCrossMarketPaper(s.id, options)),
    );
    assert.equal(new Set(starts.map((s) => s.id)).size, 1);
    const id = starts[0].id;
    assert.equal(await db.paperSession.count({ where: { strategyId: s.id } }), 1);
    console.log("PASS concurrent starts create one frozen portfolio session");
    await Promise.all(Array.from({ length: 4 }, () => advanceCrossMarketPaper(id)));
    const running = await db.paperSession.findUniqueOrThrow({ where: { id } });
    assert(isCrossMarketPaperState(running.engineState));
    const checkpoint = running.engineState.checkpoint;
    assert(checkpoint.equityCurve.length > 1);
    assert.equal(
      new Set(checkpoint.rebalances.map((r) => r.index)).size,
      checkpoint.rebalances.length,
    );
    assert.equal(
      new Set(checkpoint.equityCurve.map((p) => p.time)).size,
      checkpoint.equityCurve.length,
    );
    assert.equal(toSnapshot(running).crossMarket?.positions.length, 2);
    console.log("PASS concurrent polls retain two positions without duplicate fills or bars");
    const blocked = await update(
      new NextRequest("http://localhost/api/strategies/x", {
        method: "PUT",
        body: JSON.stringify({ universe: { timeframe: "1h" } }),
      }),
      { params: Promise.resolve({ id: s.id }) },
    );
    assert.equal(blocked.status, 409);
    console.log("PASS active portfolio settings are locked server-side");
    // A real database failure must leave every part of the checkpoint intact.
    await admin.query(
      `CREATE FUNCTION fail_update() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected checkpoint failure'; END $$; CREATE TRIGGER fail_checkpoint BEFORE UPDATE ON "PaperSession" FOR EACH ROW EXECUTE FUNCTION fail_update();`,
    );
    await assert.rejects(advanceCrossMarketPaper(id), /injected checkpoint failure/);
    assert.deepEqual(await db.paperSession.findUniqueOrThrow({ where: { id } }), running);
    await admin.query('DROP TRIGGER fail_checkpoint ON "PaperSession"');
    console.log("PASS failed checkpoint write is atomic and retryable");
    await Promise.all([advanceCrossMarketPaper(id), advanceCrossMarketPaper(id, true)]);
    const stopped = await db.paperSession.findUniqueOrThrow({ where: { id } });
    assert.equal(stopped.status, "stopped");
    assert.equal(toSnapshot(stopped).crossMarket?.positions.length, 0);
    assert(isCrossMarketPaperState(stopped.engineState));
    assert(stopped.engineState.checkpoint.trades.length > 0);
    await advanceCrossMarketPaper(id);
    assert.deepEqual(await db.paperSession.findUniqueOrThrow({ where: { id } }), stopped);
    console.log("PASS stop/poll race closes the book once; stopped polls do not advance");
    const newSession = await startCrossMarketPaper(s.id, options);
    await Promise.all([
      advanceCrossMarketPaper(newSession.id),
      reset(new NextRequest("http://localhost/reset", { method: "POST" }), {
        params: Promise.resolve({ sessionId: newSession.id }),
      }),
    ]);
    const resetRow = await db.paperSession.findUniqueOrThrow({ where: { id: newSession.id } });
    assert.equal(resetRow.status, "idle");
    assert.equal(resetRow.engineState, null);
    assert.equal(resetRow.equity, 20_000);
    console.log("PASS reset/poll race cannot resurrect positions or overwrite cleared state");
    const edge = await startCrossMarketPaper(s.id, {
      ...options,
      replayFrom: "2020-11-19T00:00:00.000Z",
    });
    const waiting = await advanceCrossMarketPaper(edge.id);
    assert.deepEqual(waiting, edge);
    assert.equal(waiting?.status, "running");
    await admin.query(`INSERT INTO candles (open_time,exchange,symbol,timeframe,open,high,low,close,volume)
      SELECT open_time + interval '24 hours', exchange,symbol,timeframe,open,high,low,close,volume
      FROM candles WHERE open_time = '2020-11-19 UTC'`);
    const resumed = await advanceCrossMarketPaper(edge.id);
    assert.equal(resumed?.barCursor?.toISOString(), "2020-11-20T00:00:00.000Z");
    assert.deepEqual(await advanceCrossMarketPaper(edge.id), resumed);
    console.log("PASS missing slot waits, then advances once after the bars arrive");
    const { DEFAULT_CUSTOM_PORTFOLIO } = await import("../src/lib/strategy/cross-market/custom");
    const custom = await db.strategy.create({
      data: {
        name: "isolated custom AI portfolio",
        nodes: [],
        edges: [],
        language: "cross_market",
        crossMarketKind: "custom-portfolio",
        params: { ...DEFAULT_CUSTOM_PORTFOLIO, longCount: 1, shortCount: 1 },
        universe: {
          exchange: "binance",
          timeframe: "1d",
          symbols: ["BTC/USDT:USDT", "ETH/USDT:USDT"],
          minBars: 120,
          minCoverage: 0.9,
        },
      },
    });
    const customSession = await startCrossMarketPaper(custom.id, options);
    const advanced = await advanceCrossMarketPaper(customSession.id);
    assert(advanced);
    const holdings = toSnapshot(advanced).crossMarket!.positions;
    assert.equal(holdings.length, 2);
    assert(holdings.some((p) => p.qty > 0) && holdings.some((p) => p.qty < 0));
    await advanceCrossMarketPaper(customSession.id, true);
    console.log("PASS custom AI portfolio loads warmup, opens long/short positions and stops");
    process.env.QUANTBLOCKS_ENABLE_PYTHON = "1";
    const { INDICATOR_TEMPLATE } = await import("../src/lib/indicators/custom-schema");
    const indicator = {
      id: "test_sma",
      name: "Test SMA",
      code: INDICATOR_TEMPLATE,
      pane: "overlay",
      outputs: ["value"],
      params: { period: 20 },
    };
    const { POST: saveIndicator } = await import("../src/app/api/indicators/custom/route");
    assert.equal(
      (
        await saveIndicator(
          new NextRequest("http://localhost/api/indicators/custom", {
            method: "POST",
            body: JSON.stringify(indicator),
          }),
        )
      ).status,
      200,
    );
    const py = await db.strategy.create({
      data: {
        name: "isolated Python portfolio",
        nodes: [],
        edges: [],
        language: "cross_market",
        crossMarketKind: "python-portfolio",
        customIndicators: [indicator],
        params: {
          code: 'def decide(history):\n    assert indicator("test_sma", history["BTC/USDT:USDT"])[-1]["value"] is not None\n    return {"BTC/USDT:USDT": 0.5, "ETH/USDT:USDT": -0.5}',
          warmupBars: 30,
          rebalanceEvery: 2,
        },
        universe: {
          exchange: "binance",
          timeframe: "1d",
          symbols: ["BTC/USDT:USDT", "ETH/USDT:USDT"],
          minBars: 120,
          minCoverage: 0.9,
        },
      },
    });
    const { POST: backtest } = await import("../src/app/api/strategies/[id]/backtests/route");
    const response = await backtest(
      new NextRequest("http://localhost/backtest", {
        method: "POST",
        body: JSON.stringify({
          startTime: "2020-01-01T00:00:00.000Z",
          endTime: "2020-11-19T00:00:00.000Z",
          initialCapital: 20000,
        }),
      }),
      { params: Promise.resolve({ id: py.id }) },
    );
    const backtestData = await response.json();
    assert.equal(response.status, 201, backtestData.error);
    assert.equal(backtestData.status, "completed");
    const pySession = await startCrossMarketPaper(py.id, options);
    const pyAdvanced = await advanceCrossMarketPaper(pySession.id);
    assert(pyAdvanced);
    assert.equal(toSnapshot(pyAdvanced).crossMarket!.positions.length, 2);
    const frozen = JSON.stringify(pyAdvanced.engineState);
    await saveIndicator(
      new NextRequest("http://localhost/api/indicators/custom", {
        method: "POST",
        body: JSON.stringify({ ...indicator, params: { period: 50 } }),
      }),
    );
    assert.equal(
      JSON.stringify(
        (await db.paperSession.findUniqueOrThrow({ where: { id: pySession.id } })).engineState,
      ),
      frozen,
    );
    assert.equal(
      (
        await update(
          new NextRequest("http://localhost/strategy", {
            method: "PUT",
            body: JSON.stringify({ customIndicators: [] }),
          }),
          { params: Promise.resolve({ id: py.id }) },
        )
      ).status,
      409,
    );
    await advanceCrossMarketPaper(pySession.id, true);
    const changed = await update(
      new NextRequest("http://localhost/strategy", {
        method: "PUT",
        body: JSON.stringify({ customIndicators: [{ ...indicator, params: { period: 25 } }] }),
      }),
      { params: Promise.resolve({ id: py.id }) },
    );
    assert.equal(changed.status, 200);
    const saved = await db.strategy.findUniqueOrThrow({ where: { id: py.id } });
    assert.equal((saved.customIndicators as (typeof indicator)[])[0].params.period, 25);
    assert.equal(
      (saved.params as { indicators: (typeof indicator)[] }).indicators[0].params.period,
      25,
    );
    const { POST: chart } = await import("../src/app/api/strategies/[id]/research-chart/route");
    for (const symbol of ["BTC/USDT:USDT", "ETH/USDT:USDT"]) {
      const chartRes = await chart(
        new NextRequest("http://localhost/chart", {
          method: "POST",
          body: JSON.stringify({ symbol }),
        }),
        { params: Promise.resolve({ id: py.id }) },
      );
      assert.equal(chartRes.status, 200);
      const chartData = await chartRes.json();
      assert.equal(chartData.symbol, symbol);
      assert.equal(chartData.warnings.length, 0);
      assert.equal(chartData.indicators.length, 3);
      assert.equal(chartData.indicators[2].fields[0].values.length, chartData.bars.length);
    }
    console.log(
      "PASS Python portfolio backtest/paper, custom indicator snapshots, active edit lock, and both market charts",
    );
    const { customNodeData } = await import("../src/lib/indicators/custom-node");
    const counter = {...indicator,id:"counter",outputs:["value","double"],params:{increment:1},code:'def update(bar,state,params):\n n=state.get("n",0)+params["increment"]\n return {"value":n,"double":2*n},{"n":n}'};
    const graphNodes = [
      {id:"counter",type:"indicator",position:{x:0,y:0},data:customNodeData({...counter,pane:"separate"})},
      {id:"above",type:"compare",position:{x:200,y:0},data:{op:">",rightType:"number",rightValue:3}},
      {id:"below",type:"compare",position:{x:200,y:200},data:{op:"<",rightType:"number",rightValue:0}},
      {id:"entry",type:"open_position",position:{x:400,y:0},data:{side:"long",qtyType:"fixed",qty:1}},
      {id:"exit",type:"close_position",position:{x:400,y:200},data:{}}
    ];
    const graphEdges = [{id:"a",source:"counter",sourceHandle:"double",target:"above",targetHandle:"left"},{id:"b",source:"above",target:"entry"},{id:"c",source:"counter",sourceHandle:"value",target:"below",targetHandle:"left"},{id:"d",source:"below",target:"exit"}];
    const customGraph = await db.strategy.create({data:{name:"isolated custom indicator graph",nodes:graphNodes,edges:graphEdges,instrument:"BTC-PERP",timeframe:"1d"}});
    const graphSession=await db.paperSession.create({data:{strategyId:customGraph.id,status:"running",timeframe:"1d"}});
    const { advanceSession } = await import("../src/lib/paper/advance");
    const graphBars=Array.from({length:6},(_,i)=>({openTime:new Date(Date.UTC(2026,9,i+1)),open:100+i,high:101+i,low:99+i,close:100+i,volume:10}));
    await advanceSession(graphSession.id,graphBars.slice(0,2));
    await Promise.all([advanceSession(graphSession.id,graphBars.slice(2)),advanceSession(graphSession.id,graphBars.slice(2))]);
    const graphRow=await db.paperSession.findUniqueOrThrow({where:{id:graphSession.id}});
    assert.equal((graphRow.engineState as {indicators:{generic:{counter:{n:number}}}}).indicators.generic.counter.n,6);
    assert.equal(await db.paperTrade.count({where:{sessionId:graphSession.id}}),1);
    const { POST: generateGraph } = await import("../src/app/api/ai/builder/generate-graph/route");
    const generated=await generateGraph(new NextRequest("http://localhost/generate",{method:"POST",body:JSON.stringify({strategyId:customGraph.id,draft:{symbol:"BTCUSDT",timeframe:"1d",direction:"long",entryConditions:[{type:"indicator_threshold",description:"counter double > 3",indicator:"custom:counter",indicatorOutput:"double",comparator:">",threshold:3}],exitConditions:[],confirmationConditions:[],filters:[],missingFields:[],assumptions:[],warnings:[],riskRules:{stopLoss:{type:"pct",value:2}}}})}));
    assert.equal(generated.status,200);
    const generatedBody=await generated.json();assert(generatedBody.graph.nodes.some((n:{data:{customDefinition?:{id:string}}})=>n.data.customDefinition?.id==="counter"));
    console.log("PASS custom graph named outputs, concurrent paper state recovery, trade fills and AI snapshot resolution");
  } finally {
    await marketPool.end();
    await db?.$disconnect();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
}
main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
