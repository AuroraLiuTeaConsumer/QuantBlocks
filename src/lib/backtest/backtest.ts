import type { StrategyGraph } from "../strategy/graphTypes";
import {
  compileGraph,
  createInitialState,
  step,
  forceClose,
  type Bar,
  type TradeEvent,
} from "../strategy/engine";
import { computeMetrics } from "./metrics";
import type { BacktestMetrics } from "./metrics";
import { barFundingCost } from "./funding";
import type { FundingRate } from "../market-data/types";

// Re-export so callers that import BacktestMetrics from here still work.
export type { BacktestMetrics };

// ---------------------------------------------------------------------------
// Candle type (OHLC series input for backtests)
// ---------------------------------------------------------------------------

export interface Candle {
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export interface BacktestConfig {
  initialCapital: number;
  feeBps: number;          // taker fee in basis points (e.g. 5 = 0.05%)
  /**
   * One-way slippage in basis points, applied by the engine to every fill
   * (entries, signal exits, SL/TP exits) so reported prices, PnL and SL/TP
   * levels all agree. 0 assumes you always trade at the reference price.
   */
  slippageBps: number;
  /** Funding rate events for the instrument. Applied per-bar when a position is open. */
  fundingRates?: FundingRate[];
  /** Duration of one candle in milliseconds — improves Sharpe/Sortino annualization. */
  timeframeMs?: number;
  /**
   * Leading bars used only to prime indicator, cross and edge-trigger state.
   * No trades are recorded and no equity points are emitted for them, so the
   * scored window starts with warmed-up indicators instead of nulls. Used by
   * the train/test split so the out-of-sample segment is not penalised for
   * starting mid-series.
   */
  warmupBars?: number;
}

export const DEFAULT_CONFIG: BacktestConfig = {
  initialCapital: 10_000,
  feeBps: 5,
  slippageBps: 0,
};

// ---------------------------------------------------------------------------
// Result types
// ---------------------------------------------------------------------------

export interface TradeRecord {
  side: "long" | "short";
  entryTime: string;
  entryPrice: number;
  exitTime: string | null;
  exitPrice: number | null;
  qty: number;
  pnl: number;
  reasonOpen: string;
  reasonClose: string | null;
}

export interface EquityPoint {
  time: string;
  equity: number;
}

export interface BacktestResult {
  metrics: BacktestMetrics;
  equityCurve: EquityPoint[];
  trades: TradeRecord[];
  debugEvents: string[];
}

// ---------------------------------------------------------------------------
// Run backtest (shared strategy engine)
// ---------------------------------------------------------------------------

/**
 * Run a strategy graph over a candle series.
 *
 * Orders are decided on a bar's close and filled at the NEXT bar's open (see
 * `step` in the engine runtime), so no result depends on knowing a price
 * before it could have been traded. Metrics, equity curve and the
 * buy-and-hold benchmark all cover the scored window only — i.e. the candles
 * after `config.warmupBars`.
 */
export function runBacktest(
  graph: StrategyGraph,
  candles: Candle[],
  config: BacktestConfig = DEFAULT_CONFIG,
): BacktestResult {
  const compiled = compileGraph(graph);
  if (!compiled.ok) {
    throw new Error(compiled.errors.map((e) => e.message).join("; "));
  }

  const stepOpts = { slippageBps: config.slippageBps };
  const warmupBars = Math.max(0, Math.min(config.warmupBars ?? 0, candles.length));

  let state = createInitialState(config.initialCapital);

  // ── Warmup: prime indicator state without scoring anything ──────────────
  for (let i = 0; i < warmupBars; i++) {
    state = step(compiled.value, candleToBar(candles[i]), state, stepOpts).state;
  }
  if (warmupBars > 0) {
    // Drop trading state accumulated during warmup, but keep indicator,
    // series and edge-trigger history — that is the whole point of warming
    // up. `risk` is kept too: SET_RISK is edge-triggered, so a stop armed
    // during warmup may never re-arm inside the scored window.
    state = {
      ...state,
      position: null,
      pendingActions: [],
      realizedPnl: 0,
      equity: config.initialCapital,
    };
  }

  const scored = warmupBars > 0 ? candles.slice(warmupBars) : candles;

  const trades: TradeRecord[] = [];
  const equityCurve: EquityPoint[] = [];
  const debugEvents: string[] = [];

  let lastOpenReason = "";
  let cumulativeFees = 0;
  let cumulativeFundingCost = 0;

  const reportEquity = () =>
    round(state.equity - cumulativeFees - cumulativeFundingCost);

  const hasFunding =
    Array.isArray(config.fundingRates) && config.fundingRates.length > 0;

  for (let i = 0; i < scored.length; i++) {
    const candle = scored[i];
    const bar = candleToBar(candle);
    const result = step(compiled.value, bar, state, stepOpts);
    state = result.state;

    for (const evt of result.events) {
      processEvent(evt, i);
    }

    // Apply funding payments when a position is open
    if (hasFunding && state.position) {
      const barOpenMs = new Date(candle.time).getTime();
      const barCloseMs = barOpenMs + (config.timeframeMs ?? 3_600_000);
      cumulativeFundingCost += barFundingCost(
        config.fundingRates!,
        state.position,
        barOpenMs,
        barCloseMs,
        candle.close,
      );
    }

    equityCurve.push({ time: candle.time, equity: reportEquity() });
  }

  // Any order still queued when the series ends never fills — there is no
  // next bar to fill it at. An open position is marked out at the last close.
  if (state.position && scored.length > 0) {
    const lastBar = candleToBar(scored[scored.length - 1]);
    const { state: closed, event } = forceClose(state, lastBar, config.slippageBps);
    state = closed;
    if (event) processEvent(event, scored.length - 1);
    if (equityCurve.length > 0) {
      equityCurve[equityCurve.length - 1] = {
        time: scored[scored.length - 1].time,
        equity: reportEquity(),
      };
    }
  }

  const metrics = computeMetrics(
    trades,
    config.initialCapital,
    equityCurve,
    scored,
    cumulativeFundingCost,
    config.timeframeMs,
  );
  return { metrics, equityCurve, trades, debugEvents };

  function processEvent(evt: TradeEvent, barIndex: number) {
    if (evt.kind === "OPENED") {
      // The engine already applied slippage when it filled this order, so the
      // event price is the real fill price — the one PnL is computed from.
      const entryPrice = evt.entryPrice;
      cumulativeFees += entryPrice * evt.qty * (config.feeBps / 10_000);
      const reasonOpen = `open_position(${evt.sourceNodeId})`;
      lastOpenReason = reasonOpen;
      trades.push({
        side: evt.side,
        entryTime: new Date(evt.timeSec * 1000).toISOString(),
        entryPrice,
        exitTime: null,
        exitPrice: null,
        qty: evt.qty,
        pnl: 0,
        reasonOpen,
        reasonClose: null,
      });
      debugEvents.push(`[bar ${barIndex}] Opened ${evt.side} @ ${entryPrice}`);
      return;
    }

    const exitPrice = evt.exitPrice;
    const exitFee = exitPrice * evt.qty * (config.feeBps / 10_000);
    cumulativeFees += exitFee;
    const netPnl = round(evt.pnl - exitFee);
    const exitTime = new Date(evt.timeSec * 1000).toISOString();
    const reasonClose = mapCloseReason(evt);

    const openIdx = trades.findLastIndex((t) => t.exitPrice === null);
    if (openIdx >= 0) {
      trades[openIdx] = {
        ...trades[openIdx],
        exitTime,
        exitPrice,
        pnl: netPnl,
        reasonClose,
      };
    } else {
      trades.push({
        side: evt.side,
        entryTime: new Date(evt.entryTimeSec * 1000).toISOString(),
        entryPrice: evt.entryPrice,
        exitTime,
        exitPrice,
        qty: evt.qty,
        pnl: netPnl,
        reasonOpen: lastOpenReason || `open_position`,
        reasonClose,
      });
    }
    debugEvents.push(
      `[bar ${barIndex}] Closed ${evt.side} @ ${exitPrice} (${evt.reason}) pnl=${netPnl}`,
    );
    lastOpenReason = "";
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function candleToBar(candle: Candle): Bar {
  return {
    timeSec: Math.floor(new Date(candle.time).getTime() / 1000),
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
  };
}

function mapCloseReason(evt: Extract<TradeEvent, { kind: "CLOSED" }>): string {
  switch (evt.reason) {
    case "stopLoss":
      return "SL hit";
    case "takeProfit":
      return "TP hit";
    case "endOfRun":
      return "end_of_backtest";
    case "signal":
      return evt.sourceNodeId
        ? `close_position(${evt.sourceNodeId})`
        : "signal";
    default:
      return evt.reason;
  }
}

function round(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}
