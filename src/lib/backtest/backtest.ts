import type { CustomGraphBatch } from "../indicators/custom-node";
import type { StrategyGraph } from "../strategy/graphTypes";
import {
  compileGraph,
  createInitialState,
  step,
  stepSignals,
  forceClose,
  type Action,
  type Bar,
  type EngineState,
  type StepResult,
  type TradeEvent,
} from "../strategy/engine";
import { computeMetrics } from "./metrics";
import type { BacktestMetrics } from "./metrics";
import { barFundingCost } from "./funding";
import type { FundingRate } from "../market-data/types";
import { exitKindOf, type TradeDetails, type TradeFill } from "./trade-details";
import { describeTrigger } from "../ai/graph-to-draft";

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
  accountRules?:import("../strategy/account-rules").AccountRules;
  customIndicators?: CustomGraphBatch;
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
  /**
   * Describes the rule behind an action node, for the trade list. Optional:
   * without it trades still record the node id.
   */
  describeTrigger?: (nodeId: string) => string | null;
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
  details?: TradeDetails;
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
  compiled.value.customIndicators = config.customIndicators;
  const stepOpts = ledgerOptions(config);
  return simulate(
    (bar, state) => step(compiled.value, bar, state, stepOpts),
    candles,
    { describeTrigger: (nodeId) => describeTrigger(graph, nodeId), ...config },
  );
}

/**
 * Advance one bar. The graph engine and an external signal source (a Python
 * strategy) both plug in here, which is what keeps their results comparable:
 * everything after the decision — fills, fees, slippage, SL/TP, funding,
 * metrics — is this one code path.
 */
type BarAdvance = (bar: Bar, state: EngineState, absIndex: number) => StepResult;

/**
 * Run a backtest from per-bar orders decided outside the graph engine.
 *
 * `signals[i]` holds the orders decided on `candles[i]`; like the graph path
 * they fill at the next bar's open.
 */
export function runSignalBacktest(
  signals: Action[][],
  candles: Candle[],
  config: BacktestConfig = DEFAULT_CONFIG,
): BacktestResult {
  if (signals.length !== candles.length) {
    throw new Error(
      `Signal/candle length mismatch: ${signals.length} signals for ${candles.length} candles.`,
    );
  }
  const stepOpts = ledgerOptions(config);
  return simulate(
    (bar, state, i) => stepSignals(bar, state, signals[i] ?? [], stepOpts),
    candles,
    config,
  );
}

function ledgerOptions(config:BacktestConfig){
  return {slippageBps:config.slippageBps,accountRules:config.accountRules??{},feeBps:config.feeBps,
    fundingCost:(p:NonNullable<EngineState["position"]>,b:Bar)=>barFundingCost(config.fundingRates??[],p,b.timeSec*1000,b.timeSec*1000+(config.timeframeMs??3600000),b.close)};
}
function simulate(
  advance: BarAdvance,
  candles: Candle[],
  config: BacktestConfig,
): BacktestResult {
  const warmupBars = Math.max(0, Math.min(config.warmupBars ?? 0, candles.length));

  let state = createInitialState(config.initialCapital);

  // ── Warmup: prime indicator state without scoring anything ──────────────
  for (let i = 0; i < warmupBars; i++) {
    state = advance(candleToBar(candles[i]), state, i).state;
  }
  if (warmupBars > 0) {
    // Drop trading state accumulated during warmup, but keep indicator,
    // series and edge-trigger history — that is the whole point of warming
    // up. `risk` is kept too: SET_RISK is edge-triggered, so a stop armed
    // during warmup may never re-arm inside the scored window.
    state = {
      ...state,
      position: null,
      pendingActions: [],account:undefined,accountCosts:0,accountHalted:false,liquidatedAt:undefined,
      realizedPnl: 0,
      equity: config.initialCapital,
    };
  }

  const scored = warmupBars > 0 ? candles.slice(warmupBars) : candles;

  const trades: TradeRecord[] = [];
  const equityCurve: EquityPoint[] = [];
  const debugEvents: string[] = [];

  let lastOpenReason = "";
  let lastOpenDetails: TradeDetails | undefined;
  /** Fills of a staged exit whose position is still partly open. */
  let stagedLegs: Array<{ fill: TradeFill; grossPnl: number; fees: number }> | null = null;
  const describeCache = new Map<string, string | null>();
  const describe = (nodeId?: string) => {
    if (!nodeId || !config.describeTrigger) return undefined;
    if (!describeCache.has(nodeId)) describeCache.set(nodeId, config.describeTrigger(nodeId));
    return describeCache.get(nodeId);
  };
  let cumulativeFees = 0;
  let cumulativeFundingCost = 0;

  const reportEquity = () =>
    round(state.equity - cumulativeFees - cumulativeFundingCost);

  const hasFunding =
    Array.isArray(config.fundingRates) && config.fundingRates.length > 0;

  for (let i = 0; i < scored.length; i++) {
    const candle = scored[i];
    const bar = candleToBar(candle);
    const result = advance(bar, state, warmupBars + i);
    for (const reason of result.rejectedEntries ?? []) debugEvents.push(candle.time + " " + reason);
    if(result.state.accountHalted && !state.accountHalted)debugEvents.push("Account risk halt at "+candle.time);
    state = result.state;

    for (const evt of result.events) {
      processEvent(evt, i);
    }

    // Apply funding payments when a position is open
    if (hasFunding && state.accountCosts != null) cumulativeFundingCost = state.accountCosts - cumulativeFees;
    else if (hasFunding && state.position) {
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
      const reasonOpen = `open_position(${evt.sourceNodeId})` + (evt.autoLeverage == null ? "" : ` · ${evt.autoLeverage}×`);
      lastOpenReason = reasonOpen;
      stagedLegs = null;
      const leverage = evt.leverage ?? evt.autoLeverage;
      const notional = entryPrice * evt.qty;
      lastOpenDetails = {
        v: 1,
        entry: { nodeId: evt.sourceNodeId, rule: describe(evt.sourceNodeId) },
        exit: { kind: "endOfRun" },
        ...(leverage != null && { leverage, margin: notional / leverage }),
        ...(evt.autoLeverage != null && { autoLeverage: true }),
        notional,
        slPrice: evt.slPrice ?? null,
        tpPrice: evt.tpPrice ?? null,
        ...(evt.equityStop != null && { equityStop: evt.equityStop }),
        ...(evt.stagedExit && { staged: {
          stop: evt.stagedExit.stop, first: evt.stagedExit.first, final: evt.stagedExit.final,
          firstFraction: evt.stagedExit.firstFraction, moveToBreakeven: evt.stagedExit.moveToBreakeven,
        } }),
        fees: 0,
        grossPnl: 0,
      };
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
        details: lastOpenDetails,
      });
      debugEvents.push(`[bar ${barIndex}] Opened ${evt.side} @ ${entryPrice}`);
      return;
    }

    const exitPrice = evt.exitPrice;
    const exitFee = exitPrice * evt.qty * (config.feeBps / 10_000);
    cumulativeFees += exitFee;
    const entryFee = evt.entryPrice * evt.qty * (config.feeBps / 10_000);
    const netPnl = round(evt.pnl - entryFee - exitFee);
    const exitTime = new Date(evt.timeSec * 1000).toISOString();
    const reasonClose = mapCloseReason(evt);
    // A staged exit closes one position in several fills (first target, then
    // the rest). It stays one trade: legs collect here until the last fill.
    const legs = [...(stagedLegs ?? []), {
      fill: { time: exitTime, price: exitPrice, qty: evt.qty, pnl: netPnl, kind: exitKindOf(evt) } satisfies TradeFill,
      grossPnl: evt.pnl,
      fees: entryFee + exitFee,
    }];
    if (evt.remainingQty) {
      stagedLegs = legs;
      debugEvents.push(
        `[bar ${barIndex}] Partly closed ${evt.side} ${evt.qty} @ ${exitPrice} (${evt.reason}) pnl=${netPnl}, ${evt.remainingQty} left`,
      );
      return;
    }
    stagedLegs = null;
    const qty = legs.reduce((sum, l) => sum + l.fill.qty, 0);
    const avgExitPrice = legs.length === 1 ? exitPrice : legs.reduce((sum, l) => sum + l.fill.price * l.fill.qty, 0) / qty;
    const pnl = legs.length === 1 ? netPnl : round(legs.reduce((sum, l) => sum + l.fill.pnl, 0));
    const exitDetails = (base: TradeDetails | undefined): TradeDetails | undefined => {
      if (!base) return undefined;
      const notional = evt.entryPrice * qty;
      return {
        ...base,
        notional,
        ...(base.leverage != null && { margin: notional / base.leverage }),
        exit: {
          kind: exitKindOf(evt),
          ...(evt.reason === "signal" && evt.sourceNodeId && { nodeId: evt.sourceNodeId, rule: describe(evt.sourceNodeId) }),
        },
        exitSlPrice: evt.slPrice ?? null,
        exitTpPrice: evt.tpPrice ?? null,
        fees: round(legs.reduce((sum, l) => sum + l.fees, 0)),
        grossPnl: legs.reduce((sum, l) => sum + l.grossPnl, 0),
        ...(legs.length > 1 && { partial: true, fills: legs.map((l) => l.fill) }),
      };
    };

    const openIdx = trades.findLastIndex((t) => t.exitPrice === null);
    if (openIdx >= 0) {
      const opened = trades[openIdx];
      trades[openIdx] = {
        ...opened,
        qty,
        exitTime,
        exitPrice: avgExitPrice,
        pnl,
        reasonClose,
        details: exitDetails(opened.details),
      };
    } else {
      trades.push({
        side: evt.side,
        entryTime: new Date(evt.entryTimeSec * 1000).toISOString(),
        entryPrice: evt.entryPrice,
        exitTime,
        exitPrice: avgExitPrice,
        qty,
        pnl,
        reasonOpen: lastOpenReason || `open_position`,
        reasonClose,
        details: exitDetails(lastOpenDetails),
      });
    }
    debugEvents.push(
      `[bar ${barIndex}] Closed ${evt.side} @ ${exitPrice} (${evt.reason}) pnl=${netPnl}`,
    );
    lastOpenReason = "";
    lastOpenDetails = undefined;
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
    case "liquidation": return "Margin liquidation";
    case "stopLoss":
      return evt.sourceNodeId==="entry-equity-stop"?"Entry equity stop":"SL hit";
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
