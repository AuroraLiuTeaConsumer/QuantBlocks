/**
 * Engine runtime: evaluate one bar through the compiled graph.
 *
 * Pure function — no side effects, no DB.
 * Returns raw actions; use applyActions() to update trading state.
 */

import { liquidationPrice, MAINTENANCE_RATE } from "../margin";
import {matchesAccount,accountDecision,accountSnapshot,equityStopPrice,type AccountRules} from "../account-rules";
import type {
  Bar,
  ExecutableGraph,
  CompiledNode,
  CompiledInput,
  EngineState,
  Action,
  StepResult,
  PositionState,
} from "./types";
import { createRsiState, stepRsi } from "./indicators/rsi";
import { indicatorRegistry } from "../../indicators/registry";
import type { IndicatorNodeConfig, IndicatorState } from "../../indicators/types";

// ── Public API ───────────────────────────────────────────────

export function createInitialState(initialEquity: number = 10_000): EngineState {
  return {
    nodeValues: {},
    prevBooleans: {},
    prevSeries: {},
    indicators: { rsi: {}, generic: {} },
    position: null,
    risk: {},
    equity: initialEquity,
    initialEquity,
    realizedPnl: 0,
    pendingActions: [],
  };
}

export interface StepOptions {
  trace?: boolean;
  accountRules?:AccountRules;
  feeBps?:number;
  fundingCost?:(position:NonNullable<EngineState["position"]>,bar:Bar)=>number;
  /**
   * One-way slippage in basis points applied to every fill, including
   * stop-loss and take-profit exits. Buys fill above the reference price,
   * sells below it.
   */
  slippageBps?: number;
}

/**
 * Evaluate one bar.
 *
 * Execution model (no lookahead):
 *
 *   1. Fill orders that were decided on the PREVIOUS bar's close, at THIS
 *      bar's open. A decision made from a bar's close can only be acted on
 *      once the next bar starts trading.
 *   2. Check intrabar SL/TP against this bar's high/low. Any position checked
 *      here was entered at this bar's open or earlier, so the whole range
 *      occurs at or after entry.
 *   3. Evaluate the graph on this bar's values and queue edge-triggered orders
 *      in `state.pendingActions` for the next bar's open.
 *   4. Mark the open position to market at this bar's close.
 *
 * Orders still pending when the series ends never fill — there is no next bar.
 * Callers that need a flat book at the end should call `forceClose`.
 */
/**
 * Shared bar pipeline. Both the graph engine and externally generated signals
 * (e.g. a Python strategy) run through this, so fills, intrabar risk exits and
 * mark-to-market have exactly one implementation and cannot drift apart.
 *
 * `decide` is called in phase 3 with the in-progress state, after this bar's
 * fills have been applied — the graph needs that ordering because indicator
 * state advances during evaluation.
 */
function runBarPhases(
  bar: Bar,
  state: EngineState,
  opts: StepOptions,
  decide: (s: EngineState) => {
    actions: Action[];
    trace?: Record<string, { kind: "number" | "boolean" | "null"; value: unknown }>;
  },
): StepResult {
  // We operate on a shallow copy to avoid mutating the caller's state
  const s: EngineState = {
    ...state,
    nodeValues: { ...state.nodeValues },
    prevBooleans: { ...state.prevBooleans },
    prevSeries: { ...state.prevSeries },
    indicators: {
      rsi: { ...state.indicators.rsi },
      generic: { ...state.indicators.generic },
    },
    position: state.position ? { ...state.position } : null,
    risk: { ...state.risk },
    pendingActions: [],
  };

  const slippageBps = opts.slippageBps ?? 0;
  const events: TradeEvent[] = [];

  // ── 1. Fill last bar's decisions at this bar's open ──────────────────────
  // `pendingActions` is optional on persisted state: sessions written before
  // deferred fills existed resume with an empty queue.
  const pending = state.pendingActions ?? [];
  const rejectedEntries: string[] = [];
  const balance = () => s.initialEquity + s.realizedPnl - (s.accountCosts ?? 0);
  const threshold = (settled: number) => s.position && liquidationPrice(settled, s.position.entryPrice,
    s.position.qty * (s.position.side === "long" ? 1 : -1));
  const belowMaintenance = (mark: number) => {
    const p = s.position;
    if (!p) return false;
    const signed = p.side === "long" ? p.qty : -p.qty;
    return balance() + signed * (mark - p.entryPrice) <= p.qty * mark * MAINTENANCE_RATE;
  };
  if (s.position && belowMaintenance(bar.open)) {
    events.push(closePosition(s, applySlippage(bar.open, s.position.side === "long" ? "sell" : "buy", slippageBps), bar.timeSec, "liquidation"));
    s.accountHalted = true;
  }
  if (pending.length > 0 && s.liquidatedAt == null && (!s.accountHalted || !!s.position)) {
    events.push(...fillActions(s, pending, bar, slippageBps, opts, rejectedEntries));
  }

  // ── 2. Intrabar risk exit ────────────────────────────────────────────────
  const feeRate = (opts.feeBps ?? 0) / 10_000;
  const fillFees = events.reduce((sum, e) => sum + (e.kind === "OPENED" ? e.entryPrice : e.exitPrice) * e.qty * feeRate, 0);
  events.push(...riskFills(s, bar, slippageBps, threshold(balance() - fillFees) ?? undefined, balance() - fillFees, feeRate));
  if (events.some(e => e.kind === "CLOSED" && e.reason === "liquidation")) {
    s.accountHalted = true;
    s.liquidatedAt = bar.timeSec;
  }

  // ── 3. Decide this bar's orders; they fill at the NEXT bar's open ────────
  const { actions, trace } = decide(s);

  // Queue deterministically: SET_RISK < CLOSE < OPEN
  s.pendingActions = sortActions(actions);

  // ── 4. Mark to market at this bar's close ────────────────────────────────
  markToMarket(s, bar.close);
  if(opts.accountRules || opts.feeBps || opts.fundingCost || s.pendingActions.some(a=>a.whenAccount)){
    const fees=events.reduce((sum,e)=>sum+(e.kind==="OPENED"?e.entryPrice:e.exitPrice)*e.qty*(opts.feeBps??0)/10000,0);
    s.accountCosts=(s.accountCosts??0)+fees+(s.position?opts.fundingCost?.(s.position,bar)??0:0);
    if (s.position && belowMaintenance(bar.close)) {
      const event = closePosition(s, applySlippage(bar.close, s.position.side === "long" ? "sell" : "buy", slippageBps), bar.timeSec, "liquidation");
      events.push(event);
      s.accountCosts += event.exitPrice * event.qty * feeRate;
      s.accountHalted = true;
      s.liquidatedAt = bar.timeSec;
      markToMarket(s, bar.close);
    }
    const unrealized=s.position?(bar.close-s.position.entryPrice)*s.position.qty*(s.position.side==="long"?1:-1):0;
    s.account=accountSnapshot(s.initialEquity,s.equity-s.accountCosts,unrealized,(s.position?.qty??0)*bar.close,s.account?.peakEquity,s.position?.autoLeverage ?? (opts.accountRules?.leverageMode === "auto" ? 1 : opts.accountRules?.leverage));
    const snapshot=s.account;
    s.pendingActions=s.pendingActions.filter(a=>!a.whenAccount || matchesAccount(a.whenAccount,snapshot));
    const decision=accountDecision(opts.accountRules??{},snapshot);
    if(decision==="halt")s.accountHalted=true;
    if(decision==="blockEntry")s.pendingActions=s.pendingActions.filter(a=>a.type!=="OPEN");
    if(decision==="flatten" || s.accountHalted)s.pendingActions=s.position?[{type:"CLOSE",reason:"signal",exitPrice:0,sourceNodeId:s.accountHalted?"account-halt":"account-flatten"}]:[];
  }

  return {
    state: s,
    ...(rejectedEntries.length && { rejectedEntries }),
    actions: s.pendingActions,
    events,
    ...(trace ? { trace } : {}),
  };
}

export function step(
  exec: ExecutableGraph,
  bar: Bar,
  state: EngineState,
  opts: StepOptions = {},
): StepResult {
  return runBarPhases(bar, state, opts, (s) => {
    const trace: Record<string, { kind: "number" | "boolean" | "null"; value: unknown }> = {};

    for (const nodeId of exec.order) {
      const node = exec.nodes[nodeId];
      let val: number | boolean | null;
      if (node.type === "indicator" && node.data.customDefinition) {
        const row = exec.customIndicators?.values[nodeId]?.[String(bar.timeSec)];
        const nextState = exec.customIndicators?.states[nodeId]?.[String(bar.timeSec)];
        if (!row || !nextState) throw new Error(`Custom indicator ${nodeId} has not been prepared for this bar`);
        for (const [field,value] of Object.entries(row)) s.nodeValues[`${nodeId}:${field}`] = value;
        s.indicators.generic[nodeId] = nextState;
        const definition = node.data.customDefinition as {outputs:string[]};
        val = row[definition.outputs[0]] ?? null;
      } else val = evaluateNode(node, bar, s);
      s.nodeValues[nodeId] = val;

      if (opts.trace) {
        trace[nodeId] = {
          kind: val === null ? "null" : typeof val === "boolean" ? "boolean" : "number",
          value: val,
        };
      }
    }

    // All cross nodes must see the same previous-bar snapshot, including
    // when multiple crosses share one or both source series.
    for (const nodeId of exec.order) {
      const node = exec.nodes[nodeId];
      if (node.type !== "cross") continue;
      for (const input of node.inputs) {
        const key = sourceValueKey(input);
        const value = s.nodeValues[key];
        s.prevSeries[key] = typeof value === "number" ? value : null;
      }
    }

    // Collect triggered actions (edge-trigger: false→true for action nodes)
    const rawActions: Action[] = [];

    for (const nodeId of exec.actionNodeIds) {
      const node = exec.nodes[nodeId];
      const val = s.nodeValues[nodeId];
      if (typeof val !== "boolean" || !val) continue;

      const prev = state.prevBooleans[nodeId] ?? false;
      if (prev) continue; // already true last bar — not a new trigger

      const action = buildAction(node, s);
      if (action) rawActions.push(action);
    }

    // Snapshot booleans for next bar
    for (const nodeId of exec.order) {
      const v = s.nodeValues[nodeId];
      if (typeof v === "boolean") {
        s.prevBooleans[nodeId] = v;
      }
    }

    return { actions: rawActions, ...(opts.trace ? { trace } : {}) };
  });
}

/**
 * Advance one bar from externally supplied orders instead of a graph.
 *
 * `actions` are the orders decided from THIS bar's data; like the graph path
 * they fill at the next bar's open. Unlike the graph path there is no edge
 * triggering — an OPEN while a position is already held, or a CLOSE while
 * flat, is simply ignored by `fillActions`, so a caller may emit the same
 * intent on every qualifying bar.
 */
export function stepSignals(
  bar: Bar,
  state: EngineState,
  actions: Action[],
  opts: StepOptions = {},
): StepResult {
  return runBarPhases(bar, state, opts, () => ({ actions }));
}

// ── Node evaluation ──────────────────────────────────────────

function evaluateNode(
  node: CompiledNode,
  bar: Bar,
  state: EngineState,
): number | boolean | null {
  const { type, data, inputs } = node;

  switch (type) {
    // ── Data ───────────────────────────────────────────────
    case "price": {
      const field = (data.field as string) ?? "close";
      switch (field) {
        case "open": return bar.open;
        case "high": return bar.high;
        case "low": return bar.low;
        default: return bar.close;
      }
    }
    case "volume":
      return bar.volume ?? 0;

    case "constant":
      return (data.value as number) ?? 0;

    case "rsi": {
      const period = (data.period as number) ?? 14;
      let rsiState = state.indicators.rsi[node.id];
      if (!rsiState) {
        rsiState = createRsiState(period);
      }
      const { value, nextState } = stepRsi(rsiState, bar.close);
      state.indicators.rsi[node.id] = nextState;
      return value;
    }

    // ── Registry-based indicator ───────────────────────────
    case "indicator": {
      const config = data as unknown as IndicatorNodeConfig;
      const indicatorId = config.indicatorId as string;
      const params = (config.params as Record<string, number | string>) ?? {};

      const def = indicatorRegistry.get(indicatorId);
      if (!def) return null;

      const nodeState = (state.indicators.generic[node.id] ?? def.createState(params)) as IndicatorState;

      const result = def.step({
        bar: { open: bar.open, high: bar.high, low: bar.low, close: bar.close, volume: bar.volume ?? 0, timeSec: bar.timeSec },
        params,
        state: nodeState,
      });

      state.indicators.generic[node.id] = result.nextState;

      // Store each named output so downstream nodes can read by sourceHandle.
      for (const [name, value] of Object.entries(result.outputs)) {
        state.nodeValues[`${node.id}:${name}`] = value;
      }

      // Return the primary output (first declared field) as the node's scalar value.
      const primaryKey = def.outputs[0]?.name;
      return primaryKey !== undefined ? (result.outputs[primaryKey] ?? null) : null;
    }

    // ── Logic ──────────────────────────────────────────────
    case "compare": {
      const left = getNumericInput(inputs, "left", 0, state);
      let right: number | null;
      if (data.rightType === "series") {
        right = getNumericInput(inputs, "right", 1, state);
      } else {
        right = (data.rightValue as number) ?? getNumericInput(inputs, "right", 1, state);
      }
      if (left === null || right === null) return false;
      return compareOp(data.op as string, left, right);
    }

    case "cross": {
      const aCur = getNumericInput(inputs, "a", 0, state);
      const bCur = getNumericInput(inputs, "b", 1, state);

      const aSourceId = resolveSourceId(inputs, "a", 0);
      const bSourceId = resolveSourceId(inputs, "b", 1);

      const aPrev = aSourceId ? (state.prevSeries[aSourceId] ?? null) : null;
      const bPrev = bSourceId ? (state.prevSeries[bSourceId] ?? null) : null;

      if (aCur === null || bCur === null || aPrev === null || bPrev === null) return false;

      if (data.direction === "crossUp") {
        return aPrev <= bPrev && aCur > bCur;
      }
      return aPrev >= bPrev && aCur < bCur; // crossDown
    }

    case "and": {
      const bools = getAllBooleans(inputs, state);
      return bools.length > 0 && bools.every(Boolean);
    }
    case "or": {
      const bools = getAllBooleans(inputs, state);
      return bools.length > 0 && bools.some(Boolean);
    }
    case "not": {
      const b = getFirstBoolean(inputs, state);
      return b === null ? false : !b;
    }

    // ── Action nodes pass through trigger boolean ──────────
    case "open_position":
    case "close_position":
    case "set_risk": {
      const b = getFirstBoolean(inputs, state);
      return b ?? false;
    }

    default:
      return null;
  }
}

// ── Action building ──────────────────────────────────────────

function buildAction(node: CompiledNode, state: EngineState): Action | null {
  const { data } = node;
  switch (node.type) {
    case "open_position": {
      const plan = data.stagedExit as NonNullable<Extract<Action, {type:"OPEN"}>["stagedExit"]> | undefined;
      const stop = getNumericInput(node.inputs, "stop", -1, state);
      const first = getNumericInput(node.inputs, "first", -1, state);
      const final = getNumericInput(node.inputs, "final", -1, state);
      let fraction = data.equityFraction as number | undefined;
      if (data.allocationUnit) {
        const value = getNumericInput(node.inputs, "allocation", -1, state);
        if (value == null || !Number.isFinite(value) || value <= 0) return null;
        fraction = Math.min(1, value / (data.allocationUnit === "percent" ? 100 : 1));
      }
      if (plan && (stop == null || first == null || final == null)) return null;
      return {
        ...(plan && { stagedExit: { ...plan, stop: stop!, first: first!, final: final! } }),
        type: "OPEN",
        side: (data.side as "long" | "short") ?? "long",
        ...(data.qtyType === "fullEquity" ? { qtyType: "fullEquity", ...(fraction != null && { equityFraction: fraction }) } : data.qtyType === "stopRisk" ? {qtyType:"stopRisk",riskBudgetPct:data.riskBudgetPct as number} : { qty: data.qty as number }),
        sourceNodeId: node.id,
      };
    }
    case "close_position":
      return {
        type: "CLOSE",
        reason: "signal",
        sourceNodeId: node.id,
        exitPrice: 0, // will be set in applyActions
      };
    case "set_risk":
      return {
        type: "SET_RISK",
        slPct: data.slPct as number | undefined,
        tpPct: data.tpPct as number | undefined,
        sourceNodeId: node.id,
      };
    default:
      return null;
  }
}

function sortActions(actions: Action[]): Action[] {
  const priority = { SET_RISK: 0, CLOSE: 1, OPEN: 2 };
  return [...actions].sort((a, b) => priority[a.type] - priority[b.type]);
}

// ── Apply actions + risk management ──────────────────────────

import type { TradeEvent } from "./types";

/**
 * Fill a batch of queued orders at `bar.open`.
 *
 * Called at the start of the bar AFTER the one that produced the orders, so a
 * decision derived from a bar's close is never filled at that same close.
 */
function fillActions(
  s: EngineState,
  actions: Action[],
  bar: Bar,
  slippageBps: number,
  opts:StepOptions,
  rejectedEntries?: string[],
): TradeEvent[] {
  const events: TradeEvent[] = [];

  for (const action of actions) {
    switch (action.type) {
      case "SET_RISK": {
        s.risk = {
          slPct: action.slPct ?? s.risk.slPct,
          tpPct: action.tpPct ?? s.risk.tpPct,
        };
        // Apply to current position
        if (s.position) {
          s.position = { ...s.position };
          if (action.slPct != null) {
            s.position.slPrice = computeSlPrice(s.position.side, s.position.entryPrice, action.slPct);
          }
          if (action.tpPct != null) {
            s.position.tpPrice = computeTpPrice(s.position.side, s.position.entryPrice, action.tpPct);
          }
        }
        break;
      }
      case "CLOSE": {
        if (s.position) {
          const exitPrice = applySlippage(
            bar.open,
            s.position.side === "long" ? "sell" : "buy",
            slippageBps,
          );
          const evt = closePosition(s, exitPrice, bar.timeSec, "signal", action.sourceNodeId);
          events.push(evt);
        }
        break;
      }
      case "OPEN": {
        if (!s.position) {
          const entryPrice = applySlippage(
            bar.open,
            action.side === "long" ? "buy" : "sell",
            slippageBps,
          );
          const equity=s.initialEquity+s.realizedPnl-(s.accountCosts??0)-events.reduce((sum,e)=>sum+(e.kind==="CLOSED"?e.exitPrice*e.qty*(opts.feeBps??0)/10000:0),0);

          const staged = action.stagedExit;
          let qty = action.qty ?? NaN;
          if (staged) {
            const dir = action.side === "long" ? 1 : -1;
            const distance = dir * (entryPrice - staged.stop);
            if (!(distance > 0 && dir * (staged.first - entryPrice) > 0 && dir * (staged.final - staged.first) > 0)) break;
          }
          // Reserve gross exposure at the open plus the cost of executing there.
          // For shorts the sell fill is below the mark, but collateral is still needed at the mark.
          const costPerUnit = Math.abs(entryPrice - bar.open) + entryPrice * (opts.feeBps ?? 0) / 10_000;
          const cap = opts.accountRules?.leverage ?? 1;
          const auto = opts.accountRules?.leverageMode === "auto";
          let leverage = auto ? 1 : cap;
          const fixedQuantity = action.qtyType == null && staged?.riskPct == null && staged?.riskCash == null;
          if (auto && fixedQuantity) {
            // Test the exact admission formula, including costs, at each allowed integer.
            while (leverage < cap && qty * (bar.open / leverage + costPerUnit) > equity) leverage++;
          }
          const capitalPerUnit = bar.open / leverage + costPerUnit;
          const stopPrice = staged ? staged.stop : s.risk.slPct != null ? computeSlPrice(action.side, entryPrice, s.risk.slPct) : null;
          const riskPct = action.qtyType === "stopRisk" ? action.riskBudgetPct : staged?.riskPct;
          const lossBudget = staged?.riskCash ?? (riskPct == null ? undefined : equity * riskPct / 100);
          if (lossBudget !== undefined || action.qtyType === "stopRisk") {
            if (!(lossBudget != null && lossBudget > 0 && Number.isFinite(lossBudget)) ||
                stopPrice == null || stopPrice <= 0 || !(action.side === "long" ? stopPrice < entryPrice : stopPrice > entryPrice)) {
              rejectedEntries?.push("Risk-based sizing requires a positive budget and a protective stop on the loss side of the fill.");
              break;
            }
            const stopFill = applySlippage(stopPrice, action.side === "long" ? "sell" : "buy", slippageBps);
            const lossPerUnit = Math.abs(entryPrice - stopFill) + (entryPrice + stopFill) * (opts.feeBps ?? 0) / 10_000;
            qty = lossBudget / lossPerUnit;
            if (action.qtyType === "stopRisk") {
              qty = Math.min(qty, equity / capitalPerUnit);
              if (qty * capitalPerUnit > equity) qty *= 1 - Number.EPSILON;
            }
          }
          if (action.qtyType === "fullEquity") {
            const fraction = action.equityFraction ?? 1;
            if (!(fraction > 0 && fraction <= 1)) break;
            qty = equity * fraction / capitalPerUnit;
            // Division can round up one ULP at the affordability boundary.
            if (qty * capitalPerUnit > equity) qty *= 1 - Number.EPSILON;
          }
          if (!(qty > 0 && Number.isFinite(qty) && entryPrice > 0 && capitalPerUnit > 0)) break;
          if (!(Number.isFinite(equity) && qty * capitalPerUnit <= equity)) {
            rejectedEntries?.push(`Insufficient capital for ${qty} units: required ${(qty * capitalPerUnit).toFixed(2)}, available ${equity.toFixed(2)}.`);
            break;
          }
          s.position = {
            ...(auto && {autoLeverage: leverage}),
            ...(opts.accountRules?.entryRiskPct && {equityStop:equityStopPrice(entryPrice,action.side==="long"?qty:-qty,equity*opts.accountRules.entryRiskPct/100)}),
            side: action.side,
            qty,
            entryPrice,
            ...(staged && { stagedExit: staged }),
            entryTimeSec: bar.timeSec,
            slPrice: stopPrice,
            tpPrice: staged ? staged.first : s.risk.tpPct != null ? computeTpPrice(action.side, entryPrice, s.risk.tpPct) : null,
          };
          events.push({
            kind: "OPENED",
            ...(auto && {autoLeverage: leverage}),
            leverage,
            side: action.side,
            qty,
            entryPrice,
            timeSec: bar.timeSec,
            sourceNodeId: action.sourceNodeId,
            slPrice: s.position.slPrice,
            tpPrice: s.position.tpPrice,
            ...(s.position.equityStop != null && { equityStop: s.position.equityStop }),
            ...(staged && { stagedExit: staged }),
          });
        }
        break;
      }
    }
  }

  return events;
}

/**
 * Intrabar stop-loss / take-profit check against this bar's high and low.
 *
 * Safe to run on the entry bar: entries fill at `bar.open`, so the bar's whole
 * range happens at or after entry. When both levels are touched in one bar we
 * cannot know the order from OHLC alone, so the stop wins (worst case).
 */
function riskFills(s: EngineState, bar: Bar, slippageBps: number, liquidation?: number, settled?: number, feeRate = 0): TradeEvent[] {
  const position = s.position;
  const plan = position?.stagedExit;
  if (!position || !plan) {
    const event = checkRisk(s, bar, slippageBps, 1, liquidation);
    return event ? [event] : [];
  }
  // Resolve opening gaps before the unknown intrabar path. For ambiguous
  // high/low crossings use the existing stop-first convention.
  const atOpen = { ...bar, high: bar.open, low: bar.open };
  const first = checkRisk(s, atOpen, slippageBps, plan.firstFraction, liquidation) ?? checkRisk(s, bar, slippageBps, plan.firstFraction, liquidation);
  if (!first || first.kind !== "CLOSED" || first.reason !== "takeProfit") return first ? [first] : [];
  const remaining = position.qty - first.qty;
  s.position = { ...position, qty: remaining, stagedExit: undefined,
    slPrice: plan.moveToBreakeven ? position.entryPrice : position.slPrice, tpPrice: plan.final };
  const openedPastFirst = position.side === "long" ? bar.open >= plan.first : bar.open <= plan.first;
  const remainingLevel = settled == null ? undefined : liquidationPrice(
    settled + first.pnl - first.exitPrice * first.qty * feeRate, position.entryPrice,
    position.side === "long" ? remaining : -remaining);
  const second = (openedPastFirst && checkRisk(s, atOpen, slippageBps, 1, remainingLevel)) ||
    checkRisk(s, { ...bar, open: openedPastFirst ? bar.open : plan.first }, slippageBps, 1, remainingLevel);
  return [{ ...first, remainingQty: remaining }, ...(second ? [second] : [])];
}

function checkRisk(s: EngineState, bar: Bar, slippageBps: number, takeProfitFraction = 1, liquidation?: number): Extract<TradeEvent, {kind:"CLOSED"}> | null {
  const pos = s.position;
  if (!pos) return null;

  const protective=pos.equityStop==null?pos.slPrice:pos.slPrice==null?pos.equityStop:(pos.side==="long"?Math.max:Math.min)(pos.equityStop,pos.slPrice);
  const liquidates = liquidation != null && (protective == null || (pos.side === "long" ? liquidation >= protective : liquidation <= protective));
  const stop = liquidates ? liquidation : protective;
  const slHit = stop!=null && (pos.side==="long"?bar.low<=stop:bar.high>=stop);
  const tpHit =
    pos.tpPrice !== null &&
    (pos.side === "long" ? bar.high >= pos.tpPrice : bar.low <= pos.tpPrice);

  if (!slHit && !tpHit) return null;

  const level = slHit ? stop! : pos.tpPrice!;
  const reason = slHit ? (liquidates ? "liquidation" : "stopLoss") : "takeProfit";
  // A stop becomes a market exit: a gap through it fills at the worse
  // opening price, never at a level the market has already skipped.
  const referencePrice = slHit
    ? (pos.side === "long" ? Math.min(level, bar.open) : Math.max(level, bar.open))
    : level;
  const exitPrice = applySlippage(referencePrice, pos.side === "long" ? "sell" : "buy", slippageBps);

  if (!slHit && takeProfitFraction < 1) s.position = { ...pos, qty: pos.qty * takeProfitFraction };
  return closePosition(s, exitPrice, bar.timeSec, reason, slHit && stop===pos.equityStop?"entry-equity-stop":undefined);
}

/** Revalue equity at a bar's close (realized PnL + open-position mark). */
function markToMarket(s: EngineState, close: number): void {
  if (s.position) {
    const dir = s.position.side === "long" ? 1 : -1;
    const diff = close - s.position.entryPrice;
    s.equity = s.initialEquity + s.realizedPnl + diff * dir * s.position.qty;
  } else {
    s.equity = s.initialEquity + s.realizedPnl;
  }
}

/** Buys fill above the reference price, sells below it. */
function applySlippage(price: number, direction: "buy" | "sell", bps: number): number {
  if (!bps) return price;
  const slip = price * (bps / 10_000);
  return direction === "buy" ? price + slip : price - slip;
}

function closePosition(
  state: EngineState,
  exitPrice: number,
  timeSec: number,
  reason: Extract<TradeEvent, {kind:"CLOSED"}>["reason"],
  sourceNodeId?: string,
): Extract<TradeEvent, {kind:"CLOSED"}> {
  const pos = state.position!;
  const raw = pos.side === "long"
    ? (exitPrice - pos.entryPrice) * pos.qty
    : (pos.entryPrice - exitPrice) * pos.qty;
  const pnl = Math.round(raw * 10000) / 10000;

  state.realizedPnl = Math.round((state.realizedPnl + pnl) * 10000) / 10000;
  state.position = null;

  return {
    kind: "CLOSED",
    side: pos.side,
    qty: pos.qty,
    entryPrice: pos.entryPrice,
    exitPrice,
    pnl,
    timeSec,
    entryTimeSec: pos.entryTimeSec,
    reason,
    sourceNodeId,
    slPrice: pos.slPrice,
    tpPrice: pos.tpPrice,
    ...(pos.equityStop != null && { equityStop: pos.equityStop }),
  };
}

// ── Helpers ──────────────────────────────────────────────────

function computeSlPrice(side: "long" | "short", entry: number, slPct: number): number {
  return side === "long"
    ? entry * (1 - slPct / 100)
    : entry * (1 + slPct / 100);
}

function computeTpPrice(side: "long" | "short", entry: number, tpPct: number): number {
  return side === "long"
    ? entry * (1 + tpPct / 100)
    : entry * (1 - tpPct / 100);
}

function getNumericInput(
  inputs: CompiledInput[],
  handle: string,
  positionalIdx: number,
  state: EngineState,
): number | null {
  const edge = inputs.find((e) => e.targetHandle === handle) ?? inputs[positionalIdx];
  if (!edge) return null;
  const key = sourceValueKey(edge);
  const v = state.nodeValues[key];
  return typeof v === "number" ? v : null;
}

function resolveSourceId(
  inputs: CompiledInput[],
  handle: string,
  positionalIdx: number,
): string | undefined {
  const edge = inputs.find((e) => e.targetHandle === handle) ?? inputs[positionalIdx];
  if (!edge) return undefined;
  return sourceValueKey(edge);
}

/**
 * Single-output indicator nodes expose a generic React Flow handle named
 * `out`, while their registry output is stored as the node's scalar value.
 * Multi-output handles retain their named `${nodeId}:${handle}` slots.
 */
function sourceValueKey(edge: CompiledInput): string {
  if (!edge.sourceHandle || edge.sourceHandle === "out") return edge.sourceId;
  return `${edge.sourceId}:${edge.sourceHandle}`;
}

function getAllBooleans(inputs: CompiledInput[], state: EngineState): boolean[] {
  return inputs
    .map((e) => state.nodeValues[e.sourceId])
    .filter((v): v is boolean => typeof v === "boolean");
}

function getFirstBoolean(inputs: CompiledInput[], state: EngineState): boolean | null {
  for (const e of inputs) {
    const v = state.nodeValues[e.sourceId];
    if (typeof v === "boolean") return v;
  }
  return null;
}

function compareOp(op: string, left: number, right: number): boolean {
  switch (op) {
    case ">":  return left > right;
    case "<":  return left < right;
    case ">=": return left >= right;
    case "<=": return left <= right;
    case "==": return left === right;
    default:   return false;
  }
}

/**
 * The position the engine will hold once its queued orders fill at `price`,
 * after its stop-loss / take-profit levels are checked against that price.
 *
 * Live trading uses this: the engine decides on a bar's close and paper fills
 * at the next bar's open, so reading `state.position` alone would act one full
 * bar late. Uses the same fill and risk code as `step`, on a copy of `state`.
 */
export function projectPosition(
  state: EngineState,
  price: number,
  timeSec: number,
  opts: Pick<StepOptions, "accountRules"> = {},
): PositionState | null {
  const s: EngineState = {
    ...state,
    position: state.position ? { ...state.position } : null,
    risk: { ...state.risk },
    pendingActions: [],
  };
  const bar: Bar = { timeSec, open: price, high: price, low: price, close: price, volume: 0 };
  fillActions(s, sortActions(state.pendingActions ?? []), bar, 0, opts);
  riskFills(s, bar, 0);
  return s.position;
}

/**
 * Force-close any open position (for end-of-backtest / session stop).
 */
export function forceClose(
  state: EngineState,
  bar: Bar,
  slippageBps: number = 0,
): { state: EngineState; event: TradeEvent | null } {
  if (!state.position) return { state, event: null };
  const s = { ...state };
  const exitPrice = applySlippage(
    bar.close,
    state.position.side === "long" ? "sell" : "buy",
    slippageBps,
  );
  const evt = closePosition(s, exitPrice, bar.timeSec, "endOfRun");
  s.pendingActions = [];
  s.equity = s.initialEquity + s.realizedPnl;
  return { state: s, event: evt };
}
