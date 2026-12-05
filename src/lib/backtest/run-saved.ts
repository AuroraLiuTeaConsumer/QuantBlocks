import {accountRulesSchema} from "../strategy/account-rules";
import { trackRun } from "./in-flight";
import { assertTradableInstrument } from "@/lib/market-data/binance-futures";
import { ruleSignals } from "@/lib/python/rule-signals";
import { readPythonRules } from "@/lib/python/read-rules";
import { customIndicatorsSchema } from "@/lib/indicators/custom-schema";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { validateGraph } from "@/lib/strategy/validator";
import { runSignalBacktest, DEFAULT_CONFIG } from "@/lib/backtest/backtest";
import {
  runPythonStrategy,
  PythonDisabledError,
  PythonStrategyError,
} from "@/lib/python/run-strategy";
import type { Action } from "@/lib/strategy/engine";
import {
  runSignalSplitBacktest,
  canSplit,
  splitIndexFor,
  MIN_SEGMENT_BARS,
  DEFAULT_TRAIN_FRACTION,
  DEFAULT_WARMUP_BARS,
} from "@/lib/backtest/split";
import type { SplitSegment } from "@/lib/backtest/split";
import type { StrategyGraph } from "@/lib/strategy/graphTypes";
import { describeTrigger } from "@/lib/ai/graph-to-draft";
import { indicatorSnapshot } from "./indicator-snapshot";
import {
  getBacktestDataLoader,
  InsufficientDataError,
} from "@/lib/backtest/data-loader";
import { HistoricalDataIngestionService } from "@/lib/market-data/ingestion/historical-service";
import {
  resolveInstrument,
  isTimeframe,
  TIMEFRAME_MS,
} from "@/lib/market-data/types";
import type { QualityReport } from "@/lib/market-data/types";
import { checkCandleQuality } from "@/lib/market-data/ingestion/quality-checker";
import { getTimescaleRepo } from "@/lib/market-data/storage/timescale.repo";
import type { Candle as BacktestCandle } from "@/lib/backtest/backtest";
import type { FundingRate } from "@/lib/market-data/types";
import { runCrossMarket } from "@/lib/backtest/cross-market-runner";
import {
  buildCrossMarketLog,
  crossMarketDataSourceLabel,
} from "@/lib/backtest/cross-market-log";
import {
  parseCrossMarketConfig,
  CrossMarketConfigError,
} from "@/lib/strategy/cross-market/config";

import type { Strategy } from "@prisma/client";
import { summarizeBacktestLog } from "@/lib/backtest/summary";

const CROSS_MARKET_SPLIT_UNAVAILABLE =
  "Out-of-sample split is not implemented for cross-market runs yet.";

// A builder run executes the exact snapshot returned by its save transaction.
export async function runSavedBacktest(req: NextRequest, strategy: Strategy, runId?: string) {
  // Tracked so a reload during the run doesn't mistake it for one a restart cut off.
  const done = runId ? trackRun(runId) : null;
  try {
    return await runSavedBacktestNow(req, strategy, runId);
  } finally {
    done?.();
  }
}

async function runSavedBacktestNow(req: NextRequest, strategy: Strategy, runId?: string) {
  const id = strategy.id;
  const graph: StrategyGraph = {
    nodes: strategy.nodes as StrategyGraph["nodes"],
    edges: strategy.edges as StrategyGraph["edges"],
  };

  const isPython = strategy.language === "python";
  const isCrossMarket = strategy.language === "cross_market";

  // A cross-sectional strategy holds a whole universe at once, so it runs
  // through the cross-market engine instead of the single-instrument path
  // below. It still lands in the same BacktestRun shape.
  if (isCrossMarket) {
    return runCrossMarketBacktest(req, strategy, runId);
  }

  if (isPython) {
    if (!strategy.pythonCode || !strategy.pythonCode.trim()) {
      return NextResponse.json(
        { error: "This strategy has no Python code yet." },
        { status: 400 },
      );
    }
  } else {
    const validation = validateGraph(graph);
    if (!validation.valid) {
      return NextResponse.json(
        { error: "Invalid strategy graph", details: validation.errors },
        { status: 400 },
      );
    }
  }

  // ── Parse request body ──────────────────────────────────────────────────

  let config = DEFAULT_CONFIG;
  let bodyStartTime: Date | null = null;
  let bodyEndTime: Date | null = null;
  // Out-of-sample scoring is on by default: a single scored window rewards
  // tuning until the curve looks good. Pass `split: false` to skip it.
  let wantSplit = true;
  let trainFraction = DEFAULT_TRAIN_FRACTION;

  try {
    const body = await req.json();
    if (body.initialCapital) config = { ...config, initialCapital: body.initialCapital };
    if (body.feeBps != null) config = { ...config, feeBps: body.feeBps };
    if (body.slippageBps != null) config = { ...config, slippageBps: body.slippageBps };
    if (body.startTime) bodyStartTime = new Date(body.startTime);
    if (body.endTime) bodyEndTime = new Date(body.endTime);
    if (body.split === false) wantSplit = false;
    if (typeof body.trainFraction === "number") {
      if (body.trainFraction <= 0 || body.trainFraction >= 1) {
        return NextResponse.json(
          { error: "trainFraction must be between 0 and 1 (exclusive)" },
          { status: 400 },
        );
      }
      trainFraction = body.trainFraction;
    }
  } catch {
    // No body / invalid JSON — use defaults
  }

  // ── Resolve instrument ──────────────────────────────────────────────────

  const mapping = resolveInstrument(strategy.instrument);
  const tf = isTimeframe(strategy.timeframe) ? strategy.timeframe : null;

  if (!mapping || !tf) {
    return NextResponse.json(
      {
        error: `Cannot resolve instrument "${strategy.instrument}" or timeframe "${strategy.timeframe}". Update the strategy settings.`,
      },
      { status: 422 },
    );
  }

  const endTime = bodyEndTime ?? new Date();
  const startTime = bodyStartTime ?? new Date(endTime.getTime() - 90 * 24 * 3600 * 1_000);
  const timeframeMs = TIMEFRAME_MS[tf];

  // ── Load candles — auto-ingest the window if coverage is insufficient ────

  let candles: BacktestCandle[];
  let dataSourceLabel: string;
  let fundingRates: FundingRate[] = [];
  let dataQuality: QualityReport | undefined;

  try {
    const loader = getBacktestDataLoader();
    let dataset: Awaited<ReturnType<typeof loader.load>>;
    let autoIngested = false;

    try {
      // Missing days at either end count as missing data, so they are fetched
      // rather than the run quietly starting late or ending early.
      dataset = await loader.load({
        exchange: mapping.exchange,
        symbol: mapping.symbol,
        timeframe: tf,
        startTime,
        endTime,
      }, { requireEdges: true });
      // Quality check on cached data so the report is always populated
      const { report } = checkCandleQuality(
        dataset.candles.map((c) => ({ ...c, openTime: new Date(c.time) })),
      );
      dataQuality = report;
    } catch (loadErr) {
      if (!(loadErr instanceof InsufficientDataError)) throw loadErr;

      // Coverage insufficient — fetch missing candles from exchange then retry
      console.log(
        `[backtest] ${loadErr.coveragePct.toFixed(1)}% coverage for ` +
          `${mapping.exchange} ${mapping.symbol} ${tf} — auto-ingesting…`,
      );
      const ingestService = new HistoricalDataIngestionService();
      const ingestResult = await ingestService.ingest(
        { exchange: mapping.exchange, symbol: mapping.symbol, timeframe: tf, startTime, endTime },
        (msg) => console.log(`[backtest ingest] ${msg}`),
      );
      autoIngested = true;
      dataQuality = ingestResult.quality;

      // One retry after ingest
      dataset = await loader.load({
        exchange: mapping.exchange,
        symbol: mapping.symbol,
        timeframe: tf,
        startTime,
        endTime,
      });
    }

    candles = dataset.candles;
    dataSourceLabel =
      `${mapping.exchange} ${mapping.symbol} ${tf} ` +
      `(${dataset.candleCount} bars, ${dataset.coveragePct.toFixed(1)}% coverage` +
      `${autoIngested ? ", auto-ingested" : ""})`;

    // Funding rates — best-effort, proceed without if unavailable
    try {
      const repo = getTimescaleRepo();
      fundingRates = await repo.queryFundingRates({
        exchange: mapping.exchange,
        symbol: mapping.symbol,
        startTime,
        endTime,
      });
    } catch {
      /* optional */
    }
  } catch (err) {
    const message =
      err instanceof InsufficientDataError
        ? `Not enough data after auto-ingest: ${err.coveragePct.toFixed(1)}% coverage ` +
          `(${err.found}/${err.expected} candles). ` +
          `The exchange may not have data for this period — try a different date range.`
        : `Failed to load market data: ${err instanceof Error ? err.message : String(err)}`;
    // Say why when the market itself is the problem (delisted / never listed).
    let listing = "";
    if (mapping.exchange === "binance") {
      try { await assertTradableInstrument(strategy.instrument); }
      catch (e) { listing = ` ${e instanceof Error ? e.message : String(e)}`; }
    }
    return NextResponse.json({ error: message + listing }, { status: 422 });
  }

  // ── Determine time range for the run record ─────────────────────────────

  const runStartTime = candles[0].time;
  const runEndTime = candles[candles.length - 1].time;

  // ── Create run record ───────────────────────────────────────────────────

  const run = await startRun(runId, {
      strategyId: id,
      mode: "backtest",
      status: "running",
      startTime: runStartTime,
      endTime: runEndTime,
  });

  try {
    // Run backtest (synchronous — fine for MVP dataset sizes)
    const runConfig = { ...config, fundingRates, timeframeMs,accountRules:accountRulesSchema.parse(strategy.accountRules??{}) };

    // A Python strategy decides orders in one pass over the series; the
    // engine then fills and scores them exactly as it does a graph's.
    let pythonSignals: Action[][] | null = null;
    let pythonStdout = "";
    let pythonWarnings: string[] = [];
    const rules = isPython ? await readPythonRules(strategy.pythonCode ?? "") : graph;
    if (!rules) {
      const py = await runPythonStrategy(strategy.pythonCode as string, candles, {indicators: customIndicatorsSchema.parse(strategy.customIndicators ?? [])});
      pythonSignals = py.actions;
      pythonStdout = py.stdout;
      pythonWarnings = py.warnings;
    }

    else pythonSignals = (await ruleSignals(rules, candles, runConfig.timeframeMs)).actions;
    const describe = (nodeId: string) => rules ? describeTrigger(rules, nodeId) : nodeId === "python" ? "Python generate_signals()" : null;
    const result = runSignalBacktest(pythonSignals, candles, { ...runConfig, describeTrigger: describe });

    // ── In-sample / out-of-sample segments ────────────────────────────────
    // Scored independently of the full-period run above, which stays the
    // primary result so the chart, trade list and CSV export are unchanged.
    let splitLog: SplitLog | null = null;
    let splitUnavailable: string | null = null;

    if (wantSplit) {
      if (canSplit(candles.length, trainFraction)) {
        const start=Math.max(0,splitIndexFor(candles.length,trainFraction)-DEFAULT_WARMUP_BARS);
        const testSignals=rules && start>0?(await ruleSignals(rules,candles.slice(start),runConfig.timeframeMs)).actions:undefined;
        const split = runSignalSplitBacktest(pythonSignals, candles, runConfig, trainFraction,testSignals);
        splitLog = {
          trainFraction: split.trainFraction,
          splitTime: split.splitTime,
          train: segmentLog(split.train),
          test: segmentLog(split.test),
        };
      } else {
        const idx = splitIndexFor(candles.length, trainFraction);
        splitUnavailable =
          `Not enough bars for an out-of-sample segment: a ` +
          `${Math.round(trainFraction * 100)}/${Math.round((1 - trainFraction) * 100)} split of ` +
          `${candles.length} bars gives ${idx} train / ${candles.length - idx} test, and each ` +
          `segment needs at least ${MIN_SEGMENT_BARS}. Widen the date range.`;
      }
    }

    // Persist trades in one round trip per 1,000 rows (a long intraday run
    // can produce thousands; one INSERT each made saving dominate the run).
    // createMany keeps array order, and the trade list orders by entry time.
    for (let i = 0; i < result.trades.length; i += 1000) {
      await prisma.trade.createMany({
        data: result.trades.slice(i, i + 1000).map((t) => ({
          runId: run.id,
          side: t.side,
          entryTime: t.entryTime,
          entryPrice: t.entryPrice,
          exitTime: t.exitTime,
          exitPrice: t.exitPrice,
          qty: t.qty,
          pnl: t.pnl,
          reasonOpen: t.reasonOpen,
          reasonClose: t.reasonClose ?? "N/A",
          ...(t.details && { details: JSON.parse(JSON.stringify(t.details)) }),
        })),
      });
    }

    const updated = await prisma.backtestRun.update({
      where: { id: run.id },
      data: {
        status: "completed",
        metrics: JSON.parse(JSON.stringify(result.metrics)),
        summary: JSON.parse(JSON.stringify(summarizeBacktestLog({ equityCurve: result.equityCurve, split: splitLog, splitUnavailable }))),
        log: JSON.parse(
          JSON.stringify({
            accountRules:runConfig.accountRules,
            debugEvents: result.debugEvents,
            equityCurve: result.equityCurve,
            initialCapital: config.initialCapital,
            // Data source metadata — consumed by BacktestPanel
            dataSource: "real",
            instrument:strategy.instrument, timeframe:tf,
            requestedStartTime:bodyStartTime?.toISOString(),requestedEndTime:bodyEndTime?.toISOString(),
            dataSourceLabel,
            fundingRatesLoaded: fundingRates.length,
            dataQuality: dataQuality ?? null,
            split: splitLog,
            splitUnavailable,
            // Cost model this run actually used, so a saved run documents its
            // own assumptions rather than inheriting whatever the defaults
            // happen to be when it is read back.
            feeBps: config.feeBps,
            slippageBps: config.slippageBps,
            language: strategy.language,
            // Indicator parameters this run used (see indicator-snapshot.ts).
            indicatorParams: isPython ? null : indicatorSnapshot(graph.nodes),
            pythonStdout: pythonStdout || null,
            pythonWarnings: pythonWarnings.length > 0 ? pythonWarnings : null,
          }),
        ),
      },
    });

    return NextResponse.json(updated, { status: 201 });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    const isUserError =
      err instanceof PythonStrategyError || err instanceof PythonDisabledError;
    const traceback =
      err instanceof PythonStrategyError ? (err.traceback ?? null) : null;
    const stdout =
      err instanceof PythonStrategyError ? (err.stdout ?? null) : null;

    await prisma.backtestRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        log: JSON.parse(
          JSON.stringify({ error: message, pythonTraceback: traceback, pythonStdout: stdout }),
        ),
      },
    });
    // A syntax error or a disabled flag is the caller's to fix, not a crash.
    return NextResponse.json(
      { error: message, traceback, stdout },
      { status: isUserError ? 400 : 500 },
    );
  }
}

// ---------------------------------------------------------------------------
// Split logging
// ---------------------------------------------------------------------------

type SegmentLog = {
  startTime: string;
  endTime: string;
  barCount: number;
  warmupBars: number;
  tradeCount: number;
  metrics: unknown;
};

type SplitLog = {
  trainFraction: number;
  splitTime: string;
  train: SegmentLog;
  test: SegmentLog;
};

/** Segment metrics only — the equity curves would double the log for no gain. */
function segmentLog(segment: SplitSegment): SegmentLog {
  return {
    startTime: segment.startTime,
    endTime: segment.endTime,
    barCount: segment.barCount,
    warmupBars: segment.warmupBars,
    tradeCount: segment.result.trades.filter((t) => t.exitPrice !== null).length,
    metrics: segment.result.metrics,
  };
}

// ---------------------------------------------------------------------------
// Cross-market runs
// ---------------------------------------------------------------------------

type StrategyRow = {
  accountRules?:unknown;
  id: string;
  language: string;
  customIndicators?: unknown;
  crossMarketKind: string | null;
  params: unknown;
  universe: unknown;
};

/**
 * Run a cross-market (cross-sectional) backtest and persist it as a
 * BacktestRun.
 *
 * The record is written in the same shape as a single-instrument run —
 * `metrics` plus `log.equityCurve` — so the existing panel renders it, with
 * the cross-sectional detail added under `log.crossMarket`.
 *
 * Request body may override the window and cost model:
 *   { startTime, endTime, initialCapital, feeBps, slippageBps,
 *     includeFunding, params, universe }
 * `params` / `universe` overrides are validated the same way the stored ones
 * are, so tuning from the UI cannot write an invalid run.
 */
async function runCrossMarketBacktest(req: NextRequest, strategy: StrategyRow, runId?: string) {
  let body: Record<string, unknown> = {};
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    /* no body — use the stored config and defaults */
  }

  let config;
  try {
    config = parseCrossMarketConfig({
      customIndicators: strategy.customIndicators,
      crossMarketKind: strategy.crossMarketKind,
      params: body.params ?? strategy.params,
      universe: body.universe ?? strategy.universe,
    });
  } catch (err) {
    const message =
      err instanceof CrossMarketConfigError
        ? err.message
        : `Invalid cross-market configuration: ${err instanceof Error ? err.message : String(err)}`;
    return NextResponse.json({ error: message }, { status: 422 });
  }

  const endTime = body.endTime ? new Date(String(body.endTime)) : new Date();
  const startTime = body.startTime
    ? new Date(String(body.startTime))
    : // Beta needs a year of history before the first trade, so a default
      // window short enough to leave nothing scored would be useless. Six
      // years covers the warmup and still leaves most of the sample.
      new Date(endTime.getTime() - 6 * 365 * 24 * 3600 * 1_000);

  if (Number.isNaN(startTime.getTime()) || Number.isNaN(endTime.getTime())) {
    return NextResponse.json({ error: "Invalid startTime or endTime." }, { status: 400 });
  }
  if (startTime >= endTime) {
    return NextResponse.json({ error: "startTime must be before endTime." }, { status: 400 });
  }

  const initialCapital = numberOr(body.initialCapital, 100_000);
  const feeBps = numberOr(body.feeBps, 5);
  const slippageBps = numberOr(body.slippageBps, 10);
  const includeFunding = body.includeFunding !== false;

  const run = await startRun(runId, {
      strategyId: strategy.id,
      mode: "backtest",
      status: "running",
      startTime: startTime.toISOString(),
      endTime: endTime.toISOString(),
  });

  try {
    const outcome = await runCrossMarket({
      exchange: config.universe.exchange,
      timeframe: config.universe.timeframe,
      startTime,
      endTime,
      accountRules:accountRulesSchema.parse(strategy.accountRules??{}),
      strategy: config.kind,
      params: config.params,
      universe: {
        symbols: config.universe.symbols,
        maxSymbols: config.universe.maxSymbols,
        minBars: config.universe.minBars,
        minCoverage: config.universe.minCoverage,
      },
      initialCapital,
      feeBps,
      slippageBps,
      includeFunding,
    });

    const { result, panelMeta, universeMeta } = outcome;

    const crossMarket = buildCrossMarketLog({
      result,
      panelMeta,
      universeMeta,
      strategyKind: outcome.strategyKind,
      params: outcome.params,
    });

    // Position episodes are this engine's trades: one row per symbol held from
    // flat to flat, which is what the trade list and CSV export can show.
    if (result.trades.length > 0) {
      await prisma.trade.createMany({
        data: result.trades.map((t) => ({
          runId: run.id,
          side: t.side,
          entryTime: t.entryTime,
          entryPrice: t.entryPrice,
          exitTime: t.exitTime,
          exitPrice: t.exitPrice,
          qty: t.qty,
          pnl: t.pnl,
          reasonOpen: t.reasonOpen,
          reasonClose: t.reasonClose ?? "N/A",
        })),
      });
    }

    const updated = await prisma.backtestRun.update({
      where: { id: run.id },
      data: {
        status: "completed",
        startTime: result.scoredFrom,
        endTime: result.scoredTo,
        metrics: JSON.parse(JSON.stringify(result.metrics)),
        summary: JSON.parse(JSON.stringify(summarizeBacktestLog({ equityCurve: result.equityCurve, split: null, splitUnavailable: CROSS_MARKET_SPLIT_UNAVAILABLE, crossMarket }))),
        log: JSON.parse(
          JSON.stringify({
            equityCurve: result.equityCurve,
            initialCapital,
            dataSource: "real",
            accountRules:strategy.accountRules,
            universe:config.universe, timeframe:config.universe.timeframe,
            dataSourceLabel: crossMarketDataSourceLabel(panelMeta, universeMeta),
            feeBps,
            slippageBps,
            language: "cross_market",
            fundingRatesLoaded: panelMeta.fundingEvents,
            requestedStartTime: startTime.toISOString(),
            requestedEndTime: endTime.toISOString(),
            includeFunding,
            // A cross-market run has no train/test split yet: splitting a
            // panel needs the warmup to be re-primed per segment, which the
            // single-instrument splitter does not model. Saying so beats
            // leaving the panel's split section silently empty.
            split: null,
            splitUnavailable: CROSS_MARKET_SPLIT_UNAVAILABLE,
            crossMarket,
          }),
        ),
      },
    });

    return NextResponse.json(updated, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    await prisma.backtestRun.update({
      where: { id: run.id },
      data: {
        status: "failed",
        log: JSON.parse(JSON.stringify({ error: message, language: "cross_market" })),
      },
    });
    // A universe with no usable data or a window shorter than the warmup is
    // the caller's to fix, not a server fault.
    const isUserError =
      /no stored|every candidate|no scorable bars|widen the date range/i.test(message);
    return NextResponse.json({ error: message }, { status: isUserError ? 422 : 500 });
  }
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

async function startRun(id: string | undefined, data: {strategyId:string; mode:string; status:string; startTime:string; endTime:string}) {
  if (!id) return prisma.backtestRun.create({data});
  // A retry owns the same turn lock and reuses its row, including after a partial trade write.
  return prisma.backtestRun.upsert({where:{id},create:{id,...data},update:{...data,trades:{deleteMany:{}}}});
}
