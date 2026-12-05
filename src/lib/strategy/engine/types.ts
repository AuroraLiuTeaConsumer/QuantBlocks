import type { CustomGraphBatch } from "../../indicators/custom-node";
/**
 * Shared strategy engine types.
 * All types are plain objects (no Maps) so they can be JSON-serialized
 * for persistence in PaperSession.engineState.
 */

// ── Bar ──────────────────────────────────────────────────────

export interface Bar {
  timeSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

// ── Compiled Graph ───────────────────────────────────────────

export interface CompiledNode {
  id: string;
  type: string;
  data: Record<string, unknown>;
  /** Incoming edges sorted by (targetHandle ?? edge.id) for determinism */
  inputs: CompiledInput[];
}

export interface CompiledInput {
  sourceId: string;
  sourceHandle?: string;
  targetHandle?: string;
  edgeId: string;
}

export interface ExecutableGraph {
  customIndicators?: CustomGraphBatch;
  /** Node IDs in topological evaluation order */
  order: string[];
  /** Keyed by node ID */
  nodes: Record<string, CompiledNode>;
  /** Pre-extracted action node IDs (subset of order) */
  actionNodeIds: string[];
}

export type CompileResult =
  | { ok: true; value: ExecutableGraph }
  | { ok: false; errors: CompileError[] };

export interface CompileError {
  nodeId?: string;
  message: string;
}

// ── Actions ──────────────────────────────────────────────────

export interface StagedExit {
  stop: number;
  first: number;
  final: number;
  firstFraction: number;
  moveToBreakeven: boolean;
  riskPct?: number;
  riskCash?: number;
}

export type Action = {whenAccount?:import("../account-rules").AccountPredicate} & (
  | { type: "SET_RISK"; slPct?: number; tpPct?: number; sourceNodeId: string }
  | { type: "OPEN"; side: "long" | "short"; qty?: number; qtyType?: "fullEquity" | "stopRisk"; riskBudgetPct?: number; equityFraction?: number; sourceNodeId: string; stagedExit?: StagedExit }
  | { type: "CLOSE"; reason: "signal" | "stopLoss" | "takeProfit"; sourceNodeId?: string; exitPrice: number });

// ── Trade Events (output of applyActions) ────────────────────

export type TradeEvent =
  | {
      kind: "OPENED";
      autoLeverage?: number;
      /** Leverage applied to this fill (the auto-selected one, or the fixed account leverage). */
      leverage?: number;
      side: "long" | "short";
      qty: number;
      entryPrice: number;
      timeSec: number;
      sourceNodeId: string;
      /** Protective levels armed at the fill, for trade reporting. */
      slPrice?: number | null;
      tpPrice?: number | null;
      equityStop?: number;
      stagedExit?: StagedExit;
    }
  | {
      kind: "CLOSED";
      side: "long" | "short";
      qty: number;
      entryPrice: number;
      remainingQty?: number;
      exitPrice: number;
      pnl: number;
      timeSec: number;
      entryTimeSec: number;
      reason: "signal" | "stopLoss" | "takeProfit" | "endOfRun" | "liquidation";
      sourceNodeId?: string;
      /** Protective levels in force when the position closed, for trade reporting. */
      slPrice?: number | null;
      tpPrice?: number | null;
      equityStop?: number;
    };

// ── Engine State (serializable) ──────────────────────────────

export interface EngineState {
  /** Per-node last computed values (number | boolean | null) */
  nodeValues: Record<string, number | boolean | null>;
  /** Previous-bar booleans for edge-trigger detection on action nodes */
  prevBooleans: Record<string, boolean>;
  /** Previous-bar series values for cross detection */
  prevSeries: Record<string, number | null>;
  /** Indicator states keyed by nodeId */
  indicators: {
    rsi: Record<string, RsiState>;
    /** Opaque state for registry-based "indicator" nodes, keyed by nodeId. */
    generic: Record<string, unknown>;
  };
  /** Trading position state */
  position: PositionState | null;
  /** Risk settings currently active */
  risk: { slPct?: number; tpPct?: number };
  /** Accounting */
  equity: number;
  initialEquity: number;
  accountCosts?:number;
  account?:import("../account-rules").AccountSnapshot;
  accountHalted?:boolean;
  liquidatedAt?:number;
  realizedPnl: number;
  /**
   * Orders decided on the last evaluated bar's close, awaiting a fill at the
   * next bar's open. Optional so paper sessions persisted before deferred
   * fills existed still deserialize; treat a missing value as an empty queue.
   */
  pendingActions?: Action[];
  /** Compact running statistics used by persistent paper-trading metrics. */
  performance?: PerformanceAccumulator;
}

export interface PerformanceAccumulator {
  barCount: number;
  returnSum: number;
  returnSumSquares: number;
  downsideSumSquares: number;
  peakEquity: number;
  maxDrawdownPct: number;
  firstClose: number | null;
  lastClose: number | null;
  closedTrades: number;
  winningTrades: number;
  losingTrades: number;
  grossProfit: number;
  grossLoss: number;
  /**
   * P&L already realized by earlier fills of a staged exit whose position is
   * still partly open. Added to the last fill so the position counts once.
   */
  openPositionPnl?: number;
}

export interface PositionState {
  /** Multiplier selected at this fill, persisted until the position closes. */
  autoLeverage?: number;
  side: "long" | "short";
  qty: number;
  entryPrice: number;
  entryTimeSec: number;
  stagedExit?: StagedExit;
  equityStop?:number;
  slPrice: number | null;
  tpPrice: number | null;
}

export interface RsiState {
  period: number;
  avgGain: number;
  avgLoss: number;
  lastClose: number | null;
  warmupCount: number;
  initialized: boolean;
}

// ── Step result ──────────────────────────────────────────────

export interface StepResult {
  rejectedEntries?: string[];
  state: EngineState;
  /** Orders queued by this bar, to be filled at the NEXT bar's open. */
  actions: Action[];
  /** Fills that happened on this bar (from orders queued on the previous one). */
  events: TradeEvent[];
  /** Node outputs for this bar (only when trace=true) */
  trace?: Record<string, { kind: "number" | "boolean" | "null"; value: unknown }>;
}
