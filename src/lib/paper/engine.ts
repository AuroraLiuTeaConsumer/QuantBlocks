/**
 * Paper Trading helpers — session snapshot conversion and DB row types.
 *
 * The actual strategy evaluation is now handled by the shared engine
 * at /src/lib/strategy/engine/. This module only provides:
 * - SessionRow / SessionSnapshot types
 * - toSnapshot() for API responses
*/

import { isCrossMarketPaperState } from "./cross-market-state";
import type { CrossMarketPaperState } from "./cross-market-state";
import type { BacktestMetrics } from "@/lib/backtest/metrics";
import type { EngineState } from "@/lib/strategy/engine";
import { computePaperMetrics } from "./metrics";

// ── Types ────────────────────────────────────────────────────

export type SessionSnapshot = {
  account?:import("../strategy/account-rules").AccountSnapshot;
  accountHalted?:boolean;
  liquidatedAt?:string;
  crossMarket?: {
    positions: CrossMarketPaperState["openPositions"];
    equityCurve: CrossMarketPaperState["checkpoint"]["equityCurve"];
    rebalances: CrossMarketPaperState["checkpoint"]["rebalances"];
    trades: CrossMarketPaperState["checkpoint"]["trades"];
    costs: CrossMarketPaperState["costs"];
    symbols: string[];
    warnings: string[];
  };
  id: string;
  strategyId: string;
  status: string;
  instrument: string;
  timeframe: string;
  lastPrice: number;
  equity: number;
  realizedPnl: number;
  unrealizedPnl: number;
  position: {
    side: "long" | "short" | null;
    qty: number;
    entryPrice: number | null;
  };
  useRealBars: boolean;
  barCursor: string | null; // ISO timestamp of last replayed candle
  startedAt: string | null;
  updatedAt: string;
  mode: string;
  replaySpeed: number | null;
  metrics: BacktestMetrics;
  metricsHistoryAvailable: boolean;
  lastBar?: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    equity?: number;
    /** Indicator values at this bar. Keyed by seriesId (`"${nodeId}:${fieldName}"`). */
    indicators?: Record<string, number | null>;
  };
  bars?: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    equity?: number;
    /** Indicator values at this bar. Keyed by seriesId (`"${nodeId}:${fieldName}"`). */
    indicators?: Record<string, number | null>;
  }>;
};

/** Minimal DB row shape (matches Prisma PaperSession). */
export type SessionRow = {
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
  engineState?: unknown;
};

// ── Snapshot helper ──────────────────────────────────────────

export function toSnapshot(row: SessionRow): SessionSnapshot {
  const engineState = row.engineState as EngineState | null | undefined;
  const cross = isCrossMarketPaperState(row.engineState) ? row.engineState : null;
  const initialEquity = engineState?.initialEquity ?? 10_000;
  return {
    account:cross?.checkpoint.account??engineState?.account,
    liquidatedAt:cross?.checkpoint.liquidatedAt ?? (engineState?.liquidatedAt != null ? new Date(engineState.liquidatedAt * 1000).toISOString() : undefined),
    accountHalted:cross?.checkpoint.accountHalted??engineState?.accountHalted,
    id: row.id,
    strategyId: row.strategyId,
    status: row.status,
    instrument: row.instrument,
    timeframe: row.timeframe,
    lastPrice: row.lastPrice,
    equity: row.equity,
    realizedPnl: row.realizedPnl,
    unrealizedPnl: row.unrealizedPnl,
    position: {
      side: (row.positionSide as "long" | "short") ?? null,
      qty: row.positionQty,
      entryPrice: row.positionEntryPrice,
    },
    useRealBars: row.useRealBars,
    barCursor: row.barCursor?.toISOString() ?? null,
    startedAt: row.startedAt?.toISOString() ?? null,
    updatedAt: row.updatedAt.toISOString(),
    mode: row.mode,
    replaySpeed: row.replaySpeed,
    metrics: cross?.metrics ?? computePaperMetrics(
      engineState?.performance,
      initialEquity,
      row.equity,
      row.timeframe,
    ),
    metricsHistoryAvailable: cross != null || engineState?.performance != null,
    ...(cross ? { crossMarket: {
      positions: cross.openPositions, equityCurve: cross.checkpoint.equityCurve,
      rebalances: cross.checkpoint.rebalances, trades: cross.checkpoint.trades,
      costs: cross.costs, symbols: cross.config.universe.symbols ?? [],
      warnings: cross.checkpoint.warnings,
    } } : {}),
  };
}
