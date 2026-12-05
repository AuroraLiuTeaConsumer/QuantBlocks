/**
 * Structured detail recorded with each backtest trade (Trade.details).
 *
 * Plain data only — imported by both the backtest engine and the workspace
 * trade list. Older trades have no details; the UI falls back to the legacy
 * reasonOpen / reasonClose strings for them.
 */

import type { TradeEvent } from "@/lib/strategy/engine/types";

export type TradeExitKind =
  | "signal"
  | "stopLoss"
  | "takeProfit"
  | "equityStop"
  | "liquidation"
  | "endOfRun"
  | "accountFlatten"
  | "accountHalt";

export type TradeDetails = {
  v: 1;
  entry: {
    /** Graph node that queued the order ("python" for hand-written Python). */
    nodeId?: string;
    /** The rule that fired, e.g. "RSI(14) < 30 AND price.close > SMA". */
    rule?: string | null;
  };
  exit: {
    kind: TradeExitKind;
    nodeId?: string;
    rule?: string | null;
  };
  /** Leverage used for this fill; auto when chosen per order by the engine. */
  leverage?: number;
  autoLeverage?: boolean;
  /** Entry notional (entry price × quantity) in quote currency. */
  notional: number;
  /** Collateral the position tied up: notional ÷ leverage. */
  margin?: number;
  /** Stop and target armed at entry. */
  slPrice?: number | null;
  tpPrice?: number | null;
  /** Account per-trade loss budget converted to a price stop. */
  equityStop?: number;
  /** Levels in force when the position closed (stops can move, e.g. to breakeven). */
  exitSlPrice?: number | null;
  exitTpPrice?: number | null;
  staged?: { stop: number; first: number; final: number; firstFraction: number; moveToBreakeven: boolean };
  /** Entry + exit trading fees charged to this trade. */
  fees: number;
  /** P&L before fees. Net P&L is the trade's pnl field. */
  grossPnl: number;
  /** The position closed in more than one fill (staged exit). */
  partial?: boolean;
  /**
   * Each fill of a staged exit, in order. The trade's qty is their sum, its
   * exit price their quantity-weighted average and its P&L their total.
   * Runs recorded before fills existed stored each fill as its own trade.
   */
  fills?: TradeFill[];
};

export type TradeFill = {
  time: string;
  price: number;
  qty: number;
  /** Net of this fill's share of entry fees and its exit fee. */
  pnl: number;
  kind: TradeExitKind;
};

export const EXIT_KIND_LABEL: Record<TradeExitKind, string> = {
  signal: "Exit rule",
  stopLoss: "Stop loss hit",
  takeProfit: "Take profit hit",
  equityStop: "Per-trade loss budget hit",
  liquidation: "Margin liquidation",
  endOfRun: "End of backtest",
  accountFlatten: "Account rule flattened",
  accountHalt: "Account halted",
};

export function isTradeDetails(value: unknown): value is TradeDetails {
  return !!value && typeof value === "object" && (value as { v?: unknown }).v === 1;
}

/** What closed a position (or one fill of a staged exit). */
export function exitKindOf(evt: Extract<TradeEvent, { kind: "CLOSED" }>): TradeExitKind {
  if (evt.reason === "stopLoss") return evt.sourceNodeId === "entry-equity-stop" ? "equityStop" : "stopLoss";
  if (evt.reason === "signal" && evt.sourceNodeId === "account-flatten") return "accountFlatten";
  if (evt.reason === "signal" && evt.sourceNodeId === "account-halt") return "accountHalt";
  return evt.reason;
}
