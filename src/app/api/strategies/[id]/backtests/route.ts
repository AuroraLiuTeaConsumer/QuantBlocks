import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { validateGraph } from "@/lib/strategy/validator";
import { runBacktest, runSignalBacktest, DEFAULT_CONFIG } from "@/lib/backtest/backtest";
import {
  runPythonStrategy,
  PythonDisabledError,
  PythonStrategyError,
} from "@/lib/python/run-strategy";
import type { Action } from "@/lib/strategy/engine";
import {
  runSplitBacktest,
  runSignalSplitBacktest,
  canSplit,
  splitIndexFor,
  MIN_SEGMENT_BARS,
  DEFAULT_TRAIN_FRACTION,
} from "@/lib/backtest/split";
import type { SplitSegment } from "@/lib/backtest/split";
import type { StrategyGraph } from "@/lib/strategy/graphTypes";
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

// POST /api/strategies/:id/backtests — run a backtest
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const strategy = await prisma.strategy.findFirst({ where: { id, deletedAt: null } });
  if (!strategy) {
    return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
  }

  const graph: StrategyGraph = {
    nodes: strategy.nodes as StrategyGraph["nodes"],
    edges: strategy.edges as StrategyGraph["edges"],
  };

  const isPython = strategy.language === "python";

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
      dataset = await loader.load({
        exchange: mapping.exchange,
        symbol: mapping.symbol,
        timeframe: tf,
        startTime,
        endTime,
      });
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
    return NextResponse.json({ error: message }, { status: 422 });
  }

  // ── Determine time range for the run record ─────────────────────────────

  const runStartTime = candles[0].time;
  const runEndTime = candles[candles.length - 1].time;

  // ── Create run record ───────────────────────────────────────────────────

  const run = await prisma.backtestRun.create({
    data: {
      strategyId: id,
      mode: "backtest",
      status: "running",
      startTime: runStartTime,
      endTime: runEndTime,
    },
  });

  try {
    // Run backtest (synchronous — fine for MVP dataset sizes)
    const runConfig = { ...config, fundingRates, timeframeMs };

    // A Python strategy decides orders in one pass over the series; the
    // engine then fills and scores them exactly as it does a graph's.
    let pythonSignals: Action[][] | null = null;
    let pythonStdout = "";
    let pythonWarnings: string[] = [];
    if (isPython) {
      const py = await runPythonStrategy(strategy.pythonCode as string, candles);
      pythonSignals = py.actions;
      pythonStdout = py.stdout;
      pythonWarnings = py.warnings;
    }

    const result = pythonSignals
      ? runSignalBacktest(pythonSignals, candles, runConfig)
      : runBacktest(graph, candles, runConfig);

    // ── In-sample / out-of-sample segments ────────────────────────────────
    // Scored independently of the full-period run above, which stays the
    // primary result so the chart, trade list and CSV export are unchanged.
    let splitLog: SplitLog | null = null;
    let splitUnavailable: string | null = null;

    if (wantSplit) {
      if (canSplit(candles.length, trainFraction)) {
        const split = pythonSignals
          ? runSignalSplitBacktest(pythonSignals, candles, runConfig, trainFraction)
          : runSplitBacktest(graph, candles, runConfig, trainFraction);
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

    // Persist trades
    for (const t of result.trades) {
      await prisma.trade.create({
        data: {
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
        },
      });
    }

    const updated = await prisma.backtestRun.update({
      where: { id: run.id },
      data: {
        status: "completed",
        metrics: JSON.parse(JSON.stringify(result.metrics)),
        log: JSON.parse(
          JSON.stringify({
            debugEvents: result.debugEvents,
            equityCurve: result.equityCurve,
            initialCapital: config.initialCapital,
            // Data source metadata — consumed by BacktestPanel
            dataSource: "real",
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
