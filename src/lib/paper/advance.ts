import {accountRulesSchema} from "../strategy/account-rules";
import { ruleSignals } from "@/lib/python/rule-signals";
import { readPythonRules } from "@/lib/python/read-rules";
import { customIndicatorsSchema, type CustomIndicator } from "@/lib/indicators/custom-schema";
import { prisma } from "@/lib/prisma";
import { stepSignals, createInitialState } from "@/lib/strategy/engine";
import type { Action, EngineState, Bar } from "@/lib/strategy/engine";
import { runPythonStrategy } from "@/lib/python/run-strategy";
import { getTimescaleRepo } from "@/lib/market-data/storage/timescale.repo";
import { resolveInstrument, isTimeframe, TIMEFRAME_MS } from "@/lib/market-data/types";
import type { Timeframe } from "@/lib/market-data/types";

/**
 * How much history a Python strategy is re-shown on each advance.
 *
 * Paper feeds bars a few at a time, but `generate_signals(bars)` wants a
 * series. Rather than keeping a Python process alive between requests, the
 * script is re-run over a trailing window whenever new bars arrive, and only
 * the signals for the new bars are used. For a causal strategy that is exactly
 * equivalent — the signal on bar i does not depend on bars after i — which is
 * what the backtest's lookahead probes are there to establish.
 *
 * The window bounds the cost. A strategy whose indicators need more than this
 * much warmup will see a shorter series here than in a backtest; 1500 bars
 * covers everything in the built-in registry several times over.
 */
const PYTHON_HISTORY_BARS = 1500;

/** Shorter than the backtest budget: this runs inside a ~1s poll. */
const PYTHON_PAPER_TIMEOUT_MS = 10_000;
import type { StrategyGraph } from "@/lib/strategy/graphTypes";
import type { Prisma } from "@prisma/client";
import { recordPaperBar } from "./metrics";

export type LastBar = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  equity: number;
  /**
   * Indicator output values at this bar, keyed by seriesId.
   * For "indicator" nodes: `"${nodeId}:${fieldName}"`.
   * For legacy "rsi" nodes: `"${nodeId}:value"`.
   * Null means the indicator is still in its warmup period.
   */
  indicators?: Record<string, number | null>;
};

export type AdvanceResult =
  | {
      kind: "advanced";
      updatedAt: Date;
      barsProcessed: number;
      bars: LastBar[];
      lastBar: LastBar | null;
    }
  | { kind: "noop" }
  | { kind: "skipped"; reason: "not-running" | "lock-lost-all-retries" }
  | { kind: "skipped"; reason: "compile-error"; errors: import("@/lib/strategy/engine/types").CompileError[] }
  | { kind: "skipped"; reason: "python-error"; message: string };

export type AdvanceBar = {
  volume: number;
  openTime: Date;
  open: number;
  high: number;
  low: number;
  close: number;
};

type TradeData = {
  sessionId: string;
  side: string;
  qty: number;
  entryTime: Date;
  entryPrice: number;
  exitTime: Date | null;
  exitPrice: number | null;
  pnl: number;
};

async function persistTrades(
  tx: Prisma.TransactionClient,
  sessionId: string,
  tradesToCreate: TradeData[],
  prevPollCloses: Array<{ qty: number; exitTime?: Date; exitPrice?: number; pnl?: number }>,
): Promise<void> {
  if (prevPollCloses.length > 0) {
    const open = await tx.paperTrade.findFirst({
      where: { sessionId, exitTime: null },
      select: { id: true },
    });
    if (!open) throw new Error(`Missing open trade for paper session ${sessionId}`);
    await tx.paperTrade.update({
      where: { id: open.id },
      data: prevPollCloses[prevPollCloses.length - 1],
    });
  }
  if (tradesToCreate.length > 0) {
    await tx.paperTrade.createMany({ data: tradesToCreate });
  }
}

/**
 * Run the strategy's Python over a trailing window and return the orders for
 * `bars` only, aligned one-to-one.
 *
 * Returns null when the window could not be loaded, which the caller treats as
 * "no new bars processed" rather than an error — the next poll retries.
 */
async function pythonSignalsForBars(
  code: string,
  instrument: string,
  timeframe: string,
  bars: AdvanceBar[],
  indicators: CustomIndicator[] = [],
): Promise<Action[][] | null> {
  const mapping = resolveInstrument(instrument);
  if (!mapping || !isTimeframe(timeframe)) return null;
  const tf = timeframe as Timeframe;
  const tfMs = TIMEFRAME_MS[tf];

  const lastMs = bars[bars.length - 1].openTime.getTime();
  const repo = getTimescaleRepo();
  const candles = await repo.queryCandles({
    exchange: mapping.exchange,
    symbol: mapping.symbol,
    timeframe: tf,
    startTime: new Date(lastMs - PYTHON_HISTORY_BARS * tfMs),
    // +1ms so the newest bar is inside the range whether the repo treats the
    // bound as inclusive or exclusive.
    endTime: new Date(lastMs + 1),
    limit: PYTHON_HISTORY_BARS + bars.length + 10,
  });
  if (candles.length === 0) return null;

  const py = await runPythonStrategy(
    code,
    candles.map((c) => ({
      time: c.openTime.toISOString(),
      open: c.open,
      high: c.high,
      low: c.low,
      close: c.close,
      volume: c.volume ?? 0,
    })),
    // The probes cost extra passes and the backtest already runs them; paying
    // for that on every poll would be wasteful.
    { lookaheadCheck: false, timeoutMs: PYTHON_PAPER_TIMEOUT_MS, indicators },
  );

  const indexByTime = new Map<number, number>();
  candles.forEach((c, i) => indexByTime.set(c.openTime.getTime(), i));

  // A bar missing from the window (a gap in stored candles) gets no orders
  // rather than borrowing another bar's.
  return bars.map((b) => {
    const idx = indexByTime.get(b.openTime.getTime());
    return idx === undefined ? [] : (py.actions[idx] ?? []);
  });
}

export async function advanceSession(
  sessionId: string,
  candidateBars: AdvanceBar[],
  maxRetries: number = 3,
): Promise<AdvanceResult> {
  if (candidateBars.length === 0) {
    return { kind: "noop" };
  }

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const session = await prisma.paperSession.findUnique({
      where: { id: sessionId },
      include: { strategy: true },
    });

    // A soft-deleted strategy's session is stopped at delete time; this is
    // the backstop for one that slipped through (e.g. started concurrently).
    if (!session || session.status !== "running" || session.strategy.deletedAt != null) {
      return { kind: "skipped", reason: "not-running" };
    }

    // Guard A — cursor pre-filter
    const cursorMs = session.barCursor?.getTime() ?? -Infinity;
    const filteredBars = candidateBars
      .filter((b) => b.openTime.getTime() > cursorMs)
      .sort((a, b) => a.openTime.getTime() - b.openTime.getTime());

    if (filteredBars.length === 0) {
      return { kind: "noop" };
    }

    const storedGraph: StrategyGraph = {
      nodes: session.strategy.nodes as StrategyGraph["nodes"],
      edges: session.strategy.edges as StrategyGraph["edges"],
    };
    const isPython = session.strategy.language === "python";

    const rules = isPython ? await readPythonRules(session.strategy.pythonCode ?? "") : storedGraph;
    const graph = rules ?? {nodes:[],edges:[]};
    let batch: Awaited<ReturnType<typeof ruleSignals>> | undefined;
    let pySignals: Action[][] | null;
    if (!rules) {
      const code = session.strategy.pythonCode;
      if (!code || !code.trim()) {
        return { kind: "skipped", reason: "python-error", message: "This strategy has no Python code." };
      }
      try {
        pySignals = await pythonSignalsForBars(
          code,
          session.instrument,
          session.timeframe,
          filteredBars,
          customIndicatorsSchema.parse(session.strategy.customIndicators ?? []),
        );
      } catch (err) {
        return {
          kind: "skipped",
          reason: "python-error",
          message: err instanceof Error ? err.message : String(err),
        };
      }
      // No history window yet — leave the cursor alone and retry next poll.
      if (!pySignals) return { kind: "noop" };
    } else {
      try {
        batch = await ruleSignals(rules, filteredBars.map(b=>({...b,time:b.openTime.toISOString(),volume:b.volume??0})),TIMEFRAME_MS[session.timeframe as Timeframe],(session.engineState as unknown as EngineState|null)??undefined,cursorMs);
        pySignals=batch.actions;
      } catch(e){return {kind:"skipped",reason:"python-error",message:e instanceof Error?e.message:String(e)};}
    }

    // Collect indicator node descriptors once per advance call so we can
    // populate LastBar.indicators after each engine step.
    type IndicatorDesc = { nodeId: string; isLegacyRsi: boolean };
    const indicatorDescs: IndicatorDesc[] = [];
    for (const node of graph.nodes) {
      if (node.type === "indicator") {
        indicatorDescs.push({ nodeId: node.id, isLegacyRsi: false });
      } else if (node.type === "rsi") {
        indicatorDescs.push({ nodeId: node.id, isLegacyRsi: true });
      }
    }
    const hasIndicators = indicatorDescs.length > 0;

    let engineState: EngineState = session.engineState
      ? (session.engineState as unknown as EngineState)
      : createInitialState(session.equity);

    const accountRules=accountRulesSchema.parse(session.strategy.accountRules??{});
    const tradesToCreate: TradeData[] = [];
    const prevPollCloses: Array<{ qty: number; exitTime?: Date; exitPrice?: number; pnl?: number }> = [];
    const processedBars: LastBar[] = [];
    let lastPrice = session.lastPrice;
    let lastBar: LastBar | null = null;
    let newBarCursor: Date | null = session.barCursor ?? null;

    for (let barIdx = 0; barIdx < filteredBars.length; barIdx++) {
      const rb = filteredBars[barIdx];
      const bar: Bar = {
        timeSec: Math.floor(rb.openTime.getTime() / 1000),
        open: rb.open,
        high: rb.high,
        low: rb.low,
        close: rb.close,
        volume: rb.volume,
      };
      newBarCursor = rb.openTime;

      const previousEquity = engineState.equity;
      const result = stepSignals(bar,engineState,pySignals[barIdx],{accountRules});
      engineState = result.state;
      if(batch) engineState.nodeValues=batch.rows[barIdx];
      engineState.performance = recordPaperBar(
        engineState.performance,
        engineState.initialEquity,
        previousEquity,
        engineState.equity,
        bar.close,
        result.events
          .filter((event) => event.kind === "CLOSED")
          .map((event) => event.pnl),
      );
      lastPrice = bar.close;

      // Collect indicator output values from nodeValues for this bar.
      let indicators: Record<string, number | null> | undefined;
      if (hasIndicators) {
        indicators = {};
        for (const d of indicatorDescs) {
          if (d.isLegacyRsi) {
            // Legacy rsi node: value stored directly at nodeId
            const raw = engineState.nodeValues[d.nodeId];
            indicators[`${d.nodeId}:value`] = typeof raw === "number" ? raw : null;
          } else {
            // Typed indicator node: values stored as "${nodeId}:${fieldName}"
            const prefix = `${d.nodeId}:`;
            for (const [key, raw] of Object.entries(engineState.nodeValues)) {
              if (key.startsWith(prefix)) {
                indicators[key] = typeof raw === "number" ? raw : null;
              }
            }
          }
        }
      }

      lastBar = {
        time: bar.timeSec,
        open: rb.open,
        high: rb.high,
        low: rb.low,
        close: rb.close,
        equity: engineState.equity,
        ...(indicators !== undefined ? { indicators } : {}),
      };
      processedBars.push(lastBar);

      for (const evt of result.events) {
        if (evt.kind === "OPENED") {
          tradesToCreate.push({
            sessionId,
            side: evt.side,
            qty: evt.qty,
            entryTime: new Date(evt.timeSec * 1000),
            entryPrice: evt.entryPrice,
            exitTime: null,
            exitPrice: null,
            pnl: 0,
          });
        } else if (evt.kind === "CLOSED") {
          const openIdx = tradesToCreate.findLastIndex((t) => t.exitTime === null);
          if (evt.remainingQty) {
            tradesToCreate.push({ sessionId, side: evt.side, qty: evt.qty,
              entryTime: new Date(evt.entryTimeSec * 1000), entryPrice: evt.entryPrice,
              exitTime: new Date(evt.timeSec * 1000), exitPrice: evt.exitPrice, pnl: evt.pnl });
            if (openIdx >= 0) tradesToCreate[openIdx].qty = evt.remainingQty;
            else prevPollCloses.push({ qty: evt.remainingQty });
          } else if (openIdx >= 0) {
            tradesToCreate[openIdx] = {
              ...tradesToCreate[openIdx],
              exitTime: new Date(evt.timeSec * 1000),
              exitPrice: evt.exitPrice,
              pnl: evt.pnl,
            };
          } else {
            prevPollCloses.push({
              qty: evt.qty,
              exitTime: new Date(evt.timeSec * 1000),
              exitPrice: evt.exitPrice,
              pnl: evt.pnl,
            });
          }
        }
      }
      if (engineState.liquidatedAt != null) break;
    }

    if(batch && engineState.liquidatedAt == null){engineState.nodeValues=batch.last;engineState.indicators=batch.indicators;engineState.prevBooleans={};engineState.prevSeries={};}
    let unrealizedPnl = 0;
    if (engineState.position) {
      const diff = lastPrice - engineState.position.entryPrice;
      const dir = engineState.position.side === "long" ? 1 : -1;
      unrealizedPnl = Math.round(diff * dir * engineState.position.qty * 10000) / 10000;
    }

    const now = new Date();
    const updates = {
      ...(engineState.liquidatedAt != null && {status:"stopped"}),
      lastPrice,
      equity: engineState.equity,
      realizedPnl: engineState.realizedPnl,
      unrealizedPnl,
      positionSide: engineState.position?.side ?? null,
      positionQty: engineState.position?.qty ?? 0,
      positionEntryPrice: engineState.position?.entryPrice ?? null,
      positionOpenedAt: engineState.position
        ? new Date(engineState.position.entryTimeSec * 1000)
        : null,
      ...(newBarCursor !== null ? { barCursor: newBarCursor } : {}),
      engineState: JSON.parse(JSON.stringify(engineState)) as Prisma.InputJsonValue,
    };

    // The conditional update locks the session row until commit. Trades and
    // cursor advance together; a failed write rolls back both for safe retry.
    const committed = await prisma.$transaction(async (tx) => {
      const updatedCount = await tx.paperSession.updateMany({
        where: { id: sessionId, updatedAt: session.updatedAt, barCursor: session.barCursor, status: "running" },
        data: { ...updates, updatedAt: now },
      });
      if (updatedCount.count === 0) return false;
      await persistTrades(tx, sessionId, tradesToCreate, prevPollCloses);
      return true;
    });
    if (!committed) continue;

    return {
      kind: "advanced",
      updatedAt: now,
      barsProcessed: filteredBars.length,
      bars: processedBars,
      lastBar,
    };
  }

  return { kind: "skipped", reason: "lock-lost-all-retries" };
}
