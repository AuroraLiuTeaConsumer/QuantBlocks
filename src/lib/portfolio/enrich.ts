/**
 * Strategy enrichment layer — pure, Prisma-free, testable.
 *
 * Takes raw DB rows (typed locally so Prisma is not a dependency) and
 * produces an EnrichedStrategy[] ready for portfolio UI components.
 *
 * Classification priority per strategy:
 *   1. running paper session  → "launched"
 *   2. completed backtest run → "testing" (source="backtest")
 *   3. stopped paper session  → "testing" (source="paper")
 *   4. nothing                → "draft"
 */

import { toSnapshot } from "@/lib/paper/engine";
import type { BacktestMetrics } from "@/lib/backtest/metrics";
import { splitFromEquity, verdictFor, type SplitLike } from "@/lib/backtest/overfit";
import type { EnrichedStrategy, MetricSource, StrategyStatus } from "./types";

// ─── Narrow local input types (no Prisma import) ─────────────────────────────

type StrategyRow = {
  id: string;
  name: string;
  description: string | null;
  instrument: string;
  timeframe: string;
  nodes: unknown;
  createdAt: Date;
  updatedAt: Date;
  deletedAt?: Date | null;
  /** "graph" | "python" | "cross_market". Older callers may omit it. */
  language?: string | null;
  /** Universe selection JSON for a cross-market strategy. */
  universe?: unknown;
  /** Registry key of the portfolio strategy, for cross-market rows. */
  crossMarketKind?: string | null;
};

/**
 * Mirrors the SessionRow shape in src/lib/paper/engine.ts.
 * All fields required so that toSnapshot() can consume this directly.
 */
type PaperSessionRow = {
  id: string;
  strategyId: string;
  status: string;
  instrument: string;
  timeframe: string;
  lastPrice: number;
  equity: number;
  realizedPnl: number;
  unrealizedPnl: number;
  positionSide: string | null;
  positionQty: number;
  positionEntryPrice: number | null;
  useRealBars: boolean;
  barCursor: Date | null;
  startedAt: Date | null;
  updatedAt: Date;
  mode: string;
  replaySpeed: number | null;
  engineState: unknown;
};

type BacktestRunRow = {
  strategyId: string;
  metrics: unknown;
  log: unknown;
  createdAt: Date;
};

type PaperTradeRow = {
  sessionId: string;
  pnl: number;
  exitTime: Date | null;
};

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Downsample an array to at most `max` evenly-spaced points.
 * Preserves the first and last element when possible.
 */
function downsample(arr: number[], max = 24): number[] {
  if (arr.length <= max) return arr;
  const step = (arr.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => arr[Math.round(i * step)]);
}

/**
 * Build the equity spark series from paper-trade history.
 * Starts at `initialEquity` and adds each closed trade's pnl.
 * Returns [] when there are fewer than 2 points (insufficient data).
 */
function buildPaperSpark(
  sessionId: string,
  initialEquity: number,
  paperTradesBySession: Map<string, PaperTradeRow[]>,
): number[] {
  const trades = (paperTradesBySession.get(sessionId) ?? []).filter(
    (t) => t.exitTime !== null,
  );
  if (trades.length === 0) return [];
  let running = initialEquity;
  const values: number[] = [initialEquity];
  for (const t of trades) {
    running += t.pnl;
    values.push(running);
  }
  return values.length >= 2 ? downsample(values) : [];
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** Overfit summary of a completed backtest run (see lib/backtest/overfit.ts). */
function oosSummary(run: { log: unknown } | undefined): EnrichedStrategy["oos"] {
  if (!run) return null;
  const log = (run.log ?? {}) as {
    split?: SplitLike | null;
    splitUnavailable?: string | null;
    equityCurve?: Array<{ time: string; equity: number }>;
    crossMarket?: { rebalances?: Array<{ time: string }> };
  };
  let split: SplitLike | null = log.split ?? null;
  if (!split && log.crossMarket && Array.isArray(log.equityCurve)) {
    split = splitFromEquity(log.equityCurve, 0.7, (log.crossMarket.rebalances ?? []).map((r) => r.time));
  }
  const v = verdictFor(split, log.splitUnavailable);
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  return {
    isSharpe: num(split?.train.metrics?.sharpe),
    oosSharpe: num(split?.test.metrics?.sharpe),
    level: v.level,
    stat: v.stat,
  };
}

export function enrichStrategies(input: {
  strategies: StrategyRow[];
  sessions: PaperSessionRow[];
  backtests: BacktestRunRow[];
  paperTradesBySession: Map<string, PaperTradeRow[]>;
}): EnrichedStrategy[] {
  const { strategies, sessions, backtests, paperTradesBySession } = input;

  // ── Build per-strategy "best session" map ─────────────────────────────────
  // Sessions arrive ordered by updatedAt DESC (from the API query).
  // Priority: running > stopped; among equal status keep the first (most recent).
  const bestSession = new Map<string, PaperSessionRow>();
  for (const s of sessions) {
    const existing = bestSession.get(s.strategyId);
    if (!existing) {
      bestSession.set(s.strategyId, s);
    } else if (existing.status === "stopped" && s.status === "running") {
      // A running session always wins over a stopped one.
      bestSession.set(s.strategyId, s);
    }
    // Both stopped → keep first (more recent updatedAt). Both running → keep first.
  }

  // ── Build per-strategy "best backtest" map ────────────────────────────────
  // Backtests arrive ordered by createdAt DESC; first per strategyId = most recent.
  const bestBacktest = new Map<string, BacktestRunRow>();
  for (const b of backtests) {
    if (!bestBacktest.has(b.strategyId)) {
      bestBacktest.set(b.strategyId, b);
    }
  }

  // ── Enrich each strategy ──────────────────────────────────────────────────
  return strategies.map((s): EnrichedStrategy => {
    const nodes = Array.isArray(s.nodes) ? s.nodes.length : 0;
    const language = s.language ?? "graph";
    const base = {
      id: s.id,
      name: s.name,
      description: s.description,
      instrument: language === "cross_market" ? "Multiple markets" : s.instrument,
      timeframe: s.timeframe,
      language,
      universeLabel:
        language === "cross_market" ? describeStoredUniverse(s) : null,
      nodes,
      createdAt: s.createdAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
      deletedAt: s.deletedAt ? s.deletedAt.toISOString() : null,
    };

    const session = bestSession.get(s.id);
    const backtest = bestBacktest.get(s.id);

    // ── LAUNCHED ────────────────────────────────────────────────────────────
    if (session?.status === "running") {
      try {
        const snapshot = toSnapshot(session);
        const allocated = (session.engineState as Record<string, unknown> | null)?.initialEquity as number ?? 10_000;
        const equity = snapshot.equity;
        const pnlAbs = equity - allocated;
        const roi = allocated > 0 ? (pnlAbs / allocated) * 100 : 0;
        const spark = snapshot.crossMarket ? downsample(snapshot.crossMarket.equityCurve.map(p => p.equity)) : buildPaperSpark(session.id, allocated, paperTradesBySession);
        return {
          ...base,
          status: "launched" as StrategyStatus,
          source: "paper" as MetricSource,
          activeSessionId: session.id,
          allocated,
          equity,
          pnlAbs,
          roi,
          estReturn: null,
          winRate: Math.round(snapshot.metrics.winRate * 100),
          maxDd: snapshot.metrics.maxDrawdownPct,
          sharpe: snapshot.metrics.sharpe ?? null,
          trades: snapshot.metrics.numberOfTrades,
          spark,
          oos: oosSummary(backtest),
        };
      } catch {
        // Fall through to draft on unexpected error.
      }
    }

    // ── TESTING — backtest ─────────────────────────────────────────────────
    if (backtest) {
      try {
        const metrics = backtest.metrics as BacktestMetrics;
        const log = backtest.log as { equityCurve?: Array<{ equity: number }> } | null;
        const curve = log?.equityCurve ?? [];
        const values = curve.map((p) => p.equity);
        const spark = downsample(values);
        return {
          ...base,
          status: "testing" as StrategyStatus,
          source: "backtest" as MetricSource,
          activeSessionId: null,
          allocated: null,
          equity: null,
          pnlAbs: null,
          roi: null,
          estReturn: metrics.totalReturnPct,
          winRate: Math.round(metrics.winRate * 100),
          maxDd: metrics.maxDrawdownPct,
          sharpe: metrics.sharpe ?? null,
          trades: metrics.numberOfTrades,
          spark,
          oos: oosSummary(backtest),
        };
      } catch {
        // Fall through to stopped-session check on parse error.
      }
    }

    // ── TESTING — stopped paper session ────────────────────────────────────
    if (session?.status === "stopped") {
      try {
        const snapshot = toSnapshot(session);
        const initialEquity =
          (session.engineState as Record<string, unknown> | null)?.initialEquity as number ?? 10_000;
        const spark = snapshot.crossMarket ? downsample(snapshot.crossMarket.equityCurve.map(p => p.equity)) : buildPaperSpark(session.id, initialEquity, paperTradesBySession);
        return {
          ...base,
          status: "testing" as StrategyStatus,
          source: "paper" as MetricSource,
          activeSessionId: null,
          allocated: null,
          equity: null,
          pnlAbs: null,
          roi: null,
          estReturn: snapshot.metrics.totalReturnPct,
          winRate: Math.round(snapshot.metrics.winRate * 100),
          maxDd: snapshot.metrics.maxDrawdownPct,
          sharpe: snapshot.metrics.sharpe ?? null,
          trades: snapshot.metrics.numberOfTrades,
          spark,
          oos: oosSummary(backtest),
        };
      } catch {
        // Fall through to draft.
      }
    }

    // ── DRAFT ──────────────────────────────────────────────────────────────
    return {
      ...base,
      status: "draft" as StrategyStatus,
      source: null,
      activeSessionId: null,
      allocated: null,
      equity: null,
      pnlAbs: null,
      roi: null,
      estReturn: null,
      winRate: 0,
      maxDd: 0,
      sharpe: null,
      trades: null,
      spark: [],
      oos: null,
    };
  });
}

/**
 * Short label for a cross-market strategy's universe, e.g.
 * "betting-against-beta · binance 1d · all stored".
 *
 * Read defensively: these are JSON columns written by the API, and a row saved
 * by an older build may be missing fields.
 */
function describeStoredUniverse(s: StrategyRow): string {
  const u = (s.universe ?? {}) as Record<string, unknown>;
  const exchange = typeof u.exchange === "string" ? u.exchange : "binance";
  const timeframe = typeof u.timeframe === "string" ? u.timeframe : s.timeframe;
  const scope =
    Array.isArray(u.symbols) && u.symbols.length > 0
      ? `${u.symbols.length} symbols`
      : typeof u.maxSymbols === "number"
        ? `top ${u.maxSymbols}`
        : "all stored";
  const kind = s.crossMarketKind ?? "cross-market";
  return `${kind} · ${exchange} ${timeframe} · ${scope}`;
}
