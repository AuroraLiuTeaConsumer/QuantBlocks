import { startCrossMarketPaper } from "@/lib/paper/cross-market";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { toSnapshot } from "@/lib/paper/engine";
import type { SessionRow } from "@/lib/paper/engine";
import { accountRulesSchema, accountSnapshot } from "@/lib/strategy/account-rules";
import { createInitialState } from "@/lib/strategy/engine";
import type { Prisma } from "@prisma/client";
import { resolveInstrument, isTimeframe, TIMEFRAME_MS } from "@/lib/market-data/types";
import { assertTradableInstrument, MarketNotTradableError } from "@/lib/market-data/binance-futures";
import { getBacktestDataLoader, InsufficientDataError } from "@/lib/backtest/data-loader";
import { HistoricalDataIngestionService } from "@/lib/market-data/ingestion/historical-service";
import { isWorkerAlive } from "@/lib/redis/client";

const INITIAL_EQUITY = 10_000;

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  // Optional body: { replayFrom?: string (ISO date), replaySpeed?: number (bars/sec, max 600) }
  let requestBody: Record<string, unknown> = {};
  let replayFrom: Date | null = null;
  let replaySpeed: number | null = null;
  try {
    const body = await req.json() as Record<string, unknown>;
    requestBody = body;
    if (typeof body.replayFrom === "string" && body.replayFrom) {
      const d = new Date(body.replayFrom);
      if (!isNaN(d.getTime())) replayFrom = d;
    }
    if (typeof body.replaySpeed === "number" && body.replaySpeed > 0)
      replaySpeed = Math.min(Math.floor(body.replaySpeed), 600);
  } catch {
    // empty / non-JSON body — use defaults
  }

  try {
    const strategy = await prisma.strategy.findFirst({ where: { id, deletedAt: null } });
    if (strategy && strategy.language === "python" && !strategy.pythonCode?.trim()) {
      return NextResponse.json(
        { error: "This strategy has no Python code yet." },
        { status: 400 },
      );
    }
    if (!strategy) {
      return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
    }

    if (strategy.language === "cross_market") {
      try {
        const session = await startCrossMarketPaper(id, requestBody);
        return NextResponse.json(toSnapshot(session));
      } catch (error) {
        return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to start multi-market paper trading" }, { status: 422 });
      }
    }

    // If there's already a running session, return it — unless the caller
    // wants a different replay date, which requires stopping first.
    const existing = await prisma.paperSession.findFirst({
      where: { strategyId: id, status: "running", mode: { not: "live-shadow" } },
      orderBy: { createdAt: "desc" },
    });

    if (existing) {
      if (replayFrom !== null) {
        return NextResponse.json(
          {
            error:
              "A session is already running. Stop it before changing the replay date.",
            sessionId: existing.id,
          },
          { status: 409 },
        );
      }
      return NextResponse.json(toSnapshot(existing as unknown as SessionRow));
    }

    const mapping = resolveInstrument(strategy.instrument);
    const tf = isTimeframe(strategy.timeframe) ? strategy.timeframe : null;

    if (!mapping || !tf) {
      return NextResponse.json(
        { error: `Cannot resolve instrument "${strategy.instrument}" or timeframe "${strategy.timeframe}". Update the strategy settings.` },
        { status: 422 },
      );
    }

    // Paper trading follows the live market: it must be listed and trading.
    try {
      await assertTradableInstrument(strategy.instrument);
    } catch (e) {
      if (e instanceof MarketNotTradableError) return NextResponse.json({ error: e.message }, { status: e.status });
      throw e;
    }

    // ── Ensure data exists for the replay window — auto-ingest if needed ────
    const windowEnd = new Date();
    const windowStart = replayFrom ?? new Date(windowEnd.getTime() - 90 * 24 * 3600 * 1_000);
    const loader = getBacktestDataLoader();
    const query = { ...mapping, timeframe: tf, startTime: windowStart, endTime: windowEnd };
    let dataset;
    try {
      dataset = await loader.load(query);
    } catch (loadErr) {
      if (!(loadErr instanceof InsufficientDataError)) {
        const msg = loadErr instanceof Error ? loadErr.message : String(loadErr);
        return NextResponse.json({ error: `Failed to verify market data: ${msg}` }, { status: 422 });
      }
      console.log(`[paper/start] ${loadErr.coveragePct.toFixed(1)}% coverage for ${mapping.exchange} ${mapping.symbol} ${tf} — auto-ingesting…`);
      try {
        const ingestService = new HistoricalDataIngestionService();
        await ingestService.ingest(
          query,
          (msg) => console.log(`[paper ingest] ${msg}`),
        );
        dataset = await loader.load(query);
      } catch (retryErr) {
        const message =
          retryErr instanceof InsufficientDataError
            ? `Not enough data after auto-ingest: ${retryErr.coveragePct.toFixed(1)}% coverage. Try a different replay date.`
            : `Auto-ingestion failed: ${retryErr instanceof Error ? retryErr.message : String(retryErr)}`;
        return NextResponse.json({ error: message }, { status: 422 });
      }
    }

    // A cursor is exclusive. The worker expects the next open exactly one interval later.
    const firstBar = dataset.candles[0];
    const barCursor = new Date(Date.parse(firstBar.time) - TIMEFRAME_MS[tf]);
    const initialPrice = firstBar.open;

    const engineState = createInitialState(INITIAL_EQUITY);
    const rules = accountRulesSchema.parse(strategy.accountRules ?? {});
    engineState.account = accountSnapshot(INITIAL_EQUITY, INITIAL_EQUITY, 0, 0, undefined, rules.leverageMode === "auto" ? 1 : rules.leverage);

    // Choose "worker" mode only when the paper-worker process is confirmed alive
    // via its Redis heartbeat key. A live Redis with no running worker would
    // silently stall all worker-mode sessions. Fall back to "poll" otherwise.
    const workerOk = await isWorkerAlive();

    // Degraded case: caller requested accelerated replay but the worker is not
    // running. The session is created in poll mode; no replay pump will run and
    // the session will auto-stop at the live edge. Surface as a warning.
    const replayDegraded = !workerOk && replaySpeed != null;

    const session = await prisma.paperSession.create({
      data: {
        strategyId: id,
        status: "running",
        instrument: strategy.instrument,
        timeframe: strategy.timeframe,
        lastPrice: initialPrice,
        equity: INITIAL_EQUITY,
        realizedPnl: 0,
        unrealizedPnl: 0,
        positionSide: null,
        positionQty: 0,
        positionEntryPrice: null,
        useRealBars: true,
        barCursor,
        engineState: JSON.parse(JSON.stringify(engineState)) as Prisma.InputJsonValue,
        mode: workerOk ? "worker" : "poll",
        replaySpeed: replaySpeed ?? null,
        replayUntil: replaySpeed ? new Date() : null,
        startedAt: new Date(),
      },
    });

    return NextResponse.json({
      ...toSnapshot(session as unknown as SessionRow),
      ...(replayDegraded
        ? {
            warning:
              "Accelerated replay requires the paper-worker (Redis unavailable). Session will advance at poll pace and auto-stop at the live edge.",
          }
        : {}),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database error";
    console.error("[paper/start] Prisma error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
