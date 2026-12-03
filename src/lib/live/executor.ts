/**
 * Live executor — one reconcile cycle for one live session.
 *
 * Each cycle:
 *   1. apply an operator request (pause / resume / stop / kill)
 *   2. resolve orders whose outcome is unknown; nothing trades until they are
 *   3. read the exchange position and check it is what we expect. If it is
 *      not, HALT. Never "fix" a position we cannot explain.
 *   4. apply the daily loss limit
 *   5. work out the target from the strategy's shadow engine, capped by limits
 *   6. send IOC orders for the difference
 *   7. keep the reduce-only protective stop in line with the position
 *
 * Safety rules:
 *  - Orders that reduce exposure are always allowed; increasing it needs a
 *    running session, current signals and a sane price.
 *  - A timed-out order is "unknown" until looked up by client id. Nothing is
 *    resent blind.
 *  - Every decision that changes or refuses trading writes a LiveEvent.
 */

import { randomUUID } from "node:crypto";
import { projectPosition } from "@/lib/strategy/engine";
import { accountRulesSchema } from "@/lib/strategy/account-rules";
import { TIMEFRAME_MS, isTimeframe } from "@/lib/market-data/types";
import {
  capTarget,
  dailyLossPct,
  hardStopFor,
  iocLimitPrice,
  planOrders,
  sameQty,
  shadowIsCurrent,
  sign,
  stopNeedsReplace,
  targetFromEngine,
  utcDayKey,
  type Limits,
} from "./planner";
import { VenueRejectedError, VenueUncertainError, type ExecutionVenue, type MarketSpec, type OrderReport } from "./types";
import type { LiveOrderRow, LiveSessionRow, LiveStore } from "./store";

/** An order not found on the exchange this long after creation was never placed. */
const MISSING_AFTER_MS = 60_000;
/** Refuse to add exposure when the exchange mark and the strategy's last close disagree this much. */
const PRICE_SANITY_PCT = 10;
const MAX_CONSECUTIVE_FAILURES = 3;

export interface CycleDeps {
  store: LiveStore;
  venue: ExecutionVenue;
  now?: () => Date;
}

export type CycleOutcome =
  | { kind: "skipped"; reason: string }
  | { kind: "done"; status: string; actual: number; target: number | null; ordersPlaced: number };

type Ctx = {
  s: LiveSessionRow;
  store: LiveStore;
  venue: ExecutionVenue;
  now: Date;
  spec: MarketSpec;
};

const signedFill = (side: string, qty: number) => (side === "buy" ? qty : -qty);
const fmt = (n: number) => (Math.abs(n) < 1e-12 ? "0" : n.toPrecision(6).replace(/\.?0+$/, ""));

async function event(ctx: Ctx, level: "info" | "warn" | "error", kind: string, message: string, data?: unknown) {
  await ctx.store.addEvent(ctx.s.id, level, kind, message, data);
}

async function setStatus(ctx: Ctx, status: string, extra: Partial<LiveSessionRow> = {}) {
  ctx.s = { ...ctx.s, status, ...extra };
  await ctx.store.updateSession(ctx.s.id, { status, ...extra });
}

async function halt(ctx: Ctx, reason: string, data?: unknown) {
  if (ctx.s.status === "halted" && ctx.s.haltReason === reason) return;
  await setStatus(ctx, "halted", { haltReason: reason });
  await event(ctx, "error", "halted", reason, data);
}

// ── 1. Operator requests ─────────────────────────────────────────────────────

async function applyRequest(ctx: Ctx, actual: () => Promise<number>) {
  const action = ctx.s.requestedAction;
  if (!action || !(await ctx.store.takeRequest(ctx.s.id, action))) return;
  ctx.s.requestedAction = null;
  switch (action) {
    case "pause":
      if (["running", "warming"].includes(ctx.s.status)) {
        await setStatus(ctx, "paused");
        await event(ctx, "info", "paused", "Paused by operator. The position and its protective stop are kept.");
      }
      break;
    case "resume":
      if (["paused", "halted"].includes(ctx.s.status)) {
        // Resuming after a halt means the operator accepts the exchange position as it is now.
        const qty = await actual();
        await setStatus(ctx, "warming", { haltReason: null, expectedQty: qty });
        await event(ctx, "info", "resumed", `Resumed by operator with the exchange position of ${fmt(qty)} accepted as current.`);
      }
      break;
    case "stop":
      if (ctx.s.status !== "stopped") {
        await setStatus(ctx, "stopping", { haltReason: null });
        await event(ctx, "info", "stopping", "Stop requested: closing the position, then stopping.");
      }
      break;
    case "kill":
      if (ctx.s.status !== "stopped") {
        await setStatus(ctx, "stopping", { haltReason: "Kill switch" });
        await event(ctx, "error", "kill", "Kill switch: flattening now and halting.");
      }
      break;
  }
}

// ── 2. Unknown orders ────────────────────────────────────────────────────────

async function applyReport(ctx: Ctx, order: LiveOrderRow, r: OrderReport) {
  const terminal = r.status !== "open";
  const data = { status: r.status, exchangeOrderId: r.exchangeOrderId, filledQty: r.filledQty, avgPrice: r.avgPrice };
  if (terminal && order.kind !== "stop") {
    await ctx.store.accountFill(ctx.s.id, order.id, data, signedFill(order.side, r.filledQty));
    ctx.s.expectedQty = Number((ctx.s.expectedQty + signedFill(order.side, r.filledQty)).toFixed(12));
  } else {
    await ctx.store.updateOrder(order.id, data);
  }
}

/** Returns false while any order's outcome is still unknown. */
async function resolveUncertain(ctx: Ctx): Promise<boolean> {
  const pending = await ctx.store.listOrders(ctx.s.id, { statuses: ["pending", "unknown"] });
  let clear = true;
  for (const o of pending) {
    const r = await ctx.venue.getOrder(ctx.s.venueSymbol, o.clientOrderId);
    if (r) {
      await applyReport(ctx, o, r);
      await event(ctx, "info", "order-resolved", `Order ${o.clientOrderId} resolved as ${r.status}, filled ${fmt(r.filledQty)}.`);
      if (r.status === "open" && o.kind !== "stop") clear = false;
    } else if (ctx.now.getTime() - o.createdAt.getTime() > MISSING_AFTER_MS) {
      await ctx.store.updateOrder(o.id, { status: "missing", accounted: true });
      await event(ctx, "warn", "order-missing", `Order ${o.clientOrderId} never reached the exchange.`);
    } else {
      clear = false;
    }
  }
  return clear;
}

// ── 3. Drift ─────────────────────────────────────────────────────────────────

/** Did one of our protective stops fill? If so, account it and say so. */
async function accountStopFills(ctx: Ctx): Promise<boolean> {
  const stops = await ctx.store.listOrders(ctx.s.id, { kinds: ["stop"], statuses: ["open"] });
  let filled = false;
  for (const o of stops) {
    const r = await ctx.venue.getOrder(ctx.s.venueSymbol, o.clientOrderId).catch(() => null);
    if (!r || r.status === "open") continue;
    const data = { status: r.status, filledQty: r.filledQty, avgPrice: r.avgPrice };
    await ctx.store.accountFill(ctx.s.id, o.id, data, signedFill(o.side, r.filledQty));
    ctx.s.expectedQty = Number((ctx.s.expectedQty + signedFill(o.side, r.filledQty)).toFixed(12));
    if (r.filledQty > 0) filled = true;
  }
  return filled;
}

// ── 5. Target ────────────────────────────────────────────────────────────────

async function computeTarget(ctx: Ctx, actual: number, mark: number, equity: number, otherGross: number): Promise<number> {
  const { s } = ctx;
  if (s.status === "stopping") return 0;
  if (s.status === "paused" || s.status === "halted") return actual;

  const shadow = await ctx.store.getShadow(s.shadowSessionId);
  if (!shadow || shadow.strategyDeleted) {
    await halt(ctx, "The strategy was deleted or its evaluation session is gone.");
    return actual;
  }
  if (shadow.engineState?.liquidatedAt != null) {
    await setStatus(ctx, "stopping", { haltReason: "Strategy margin liquidation" });
    return 0;
  }
  if (shadow.status !== "running") {
    await halt(ctx, `Strategy evaluation is ${shadow.status}; live trading needs it running.`);
    return actual;
  }
  const tfMs = isTimeframe(s.timeframe) ? TIMEFRAME_MS[s.timeframe] : null;
  if (!tfMs) {
    await halt(ctx, `Unknown timeframe ${s.timeframe}.`);
    return actual;
  }
  if (!shadowIsCurrent(shadow.barCursor?.getTime() ?? null, tfMs, ctx.now.getTime()) || !shadow.engineState) {
    if (s.status !== "warming") {
      await setStatus(ctx, "warming");
      await event(ctx, "warn", "stale-signals", "Strategy signals are behind the market (waiting for candles). Holding the current position.");
    }
    return actual;
  }
  if (s.status === "warming") {
    await setStatus(ctx, "running");
    await event(ctx, "info", "running", "Strategy signals are current; trading.");
  }

  const rules = accountRulesSchema.safeParse(shadow.accountRules ?? {});
  const projected = projectPosition(shadow.engineState, mark, Math.floor(ctx.now.getTime() / 1000), {
    accountRules: rules.success ? rules.data : undefined,
  });
  const limits: Limits = {
    maxNotionalUsd: s.maxNotionalUsd,
    maxLeverage: s.maxLeverage,
    strategyLeverage: rules.success ? rules.data.leverage : undefined,
    maxSlippageBps: s.maxSlippageBps,
    hardStopPct: s.hardStopPct,
  };
  let target = targetFromEngine(projected, Math.floor(s.armedAt.getTime() / 1000), s.qtyMultiplier);
  target = capTarget(target, mark, Math.min(equity - otherGross / Math.min(limits.strategyLeverage ?? 1, limits.maxLeverage), s.allocationUsd), limits);
  if (target.note) await noteOnce(ctx, "target-note", target.note);

  // Exchange and strategy prices should agree; if not, only allow reducing.
  const gapPct = (Math.abs(mark - shadow.lastPrice) * 100) / shadow.lastPrice;
  const increasing = Math.abs(target.qty) > Math.abs(actual) + ctx.spec.qtyStep / 2 || sign(target.qty) * sign(actual) < 0;
  if (gapPct > PRICE_SANITY_PCT && increasing) {
    await noteOnce(ctx, "price-sanity", `Exchange mark ${fmt(mark)} is ${gapPct.toFixed(1)}% from the strategy's last close ${fmt(shadow.lastPrice)}; not adding exposure.`);
    return sign(target.qty) === sign(actual) && Math.abs(target.qty) < Math.abs(actual) ? target.qty : actual;
  }
  return target.qty;
}

/** Log a warning only when it differs from the last error we recorded. */
async function noteOnce(ctx: Ctx, kind: string, message: string) {
  if (ctx.s.lastError === message) return;
  ctx.s.lastError = message;
  await ctx.store.updateSession(ctx.s.id, { lastError: message });
  await event(ctx, "warn", kind, message);
}

// ── 6. Orders ────────────────────────────────────────────────────────────────

async function recentFailures(ctx: Ctx): Promise<number> {
  // Only recent history counts, so an old streak does not re-halt a resumed session.
  const since = new Date(ctx.now.getTime() - 15 * 60_000);
  const recent = await ctx.store.listOrders(ctx.s.id, { kinds: ["rebalance", "close"], since });
  let n = 0;
  for (const o of recent.reverse()) {
    if (o.status === "rejected" || (o.status === "canceled" && o.filledQty === 0)) n++;
    else break;
  }
  return n;
}

async function sendOrders(ctx: Ctx, actual: number, target: number, mark: number): Promise<number> {
  const plan = planOrders(actual, target, ctx.spec, mark);
  if (plan.length === 0) return 0;
  const increasing = plan.some((o) => !o.reduceOnly);
  if (increasing && ctx.s.status !== "running") return 0;

  const since = new Date(ctx.now.getTime() - 60_000);
  const lastMinute = await ctx.store.listOrders(ctx.s.id, { kinds: ["rebalance", "close"], since });
  if (lastMinute.length + plan.length > ctx.s.maxOrdersPerMinute) {
    await halt(ctx, `Order rate limit: more than ${ctx.s.maxOrdersPerMinute} orders in a minute. This usually means the position keeps failing to reach its target.`);
    return 0;
  }

  let placed = 0;
  for (const [i, leg] of plan.entries()) {
    const limitPrice = iocLimitPrice(leg.side, mark, ctx.s.maxSlippageBps);
    const clientOrderId = ctx.venue.clientOrderId(`${ctx.s.id}:${ctx.now.getTime()}:${i}:${randomUUID()}`);
    const row = await ctx.store.createOrder({
      sessionId: ctx.s.id,
      clientOrderId,
      kind: leg.kind,
      side: leg.side,
      qty: leg.qty,
      reduceOnly: leg.reduceOnly,
      limitPrice,
      triggerPrice: null,
      refPrice: mark,
      status: "pending",
    });
    placed++;
    try {
      const r = await ctx.venue.placeIoc({ symbol: ctx.s.venueSymbol, side: leg.side, qty: leg.qty, limitPrice, reduceOnly: leg.reduceOnly, clientOrderId });
      await applyReport(ctx, row, r);
      await event(ctx, r.filledQty > 0 ? "info" : "warn", "order", `${leg.side} ${fmt(leg.qty)} ${leg.reduceOnly ? "(reduce-only) " : ""}→ ${r.status}, filled ${fmt(r.filledQty)}${r.avgPrice ? ` @ ${fmt(r.avgPrice)}` : ""}.`, { clientOrderId, refPrice: mark, limitPrice });
      // Do not open the new side of a flip unless the close fully filled.
      if (r.filledQty < leg.qty - ctx.spec.qtyStep / 2) break;
    } catch (err) {
      if (err instanceof VenueRejectedError) {
        await ctx.store.accountFill(ctx.s.id, row.id, { status: "rejected", error: err.message }, 0);
        await event(ctx, "warn", "order-rejected", `${leg.side} ${fmt(leg.qty)} rejected: ${err.message}`);
      } else {
        const message = err instanceof Error ? err.message : String(err);
        await ctx.store.updateOrder(row.id, { status: "unknown", error: message });
        await event(ctx, "warn", "order-unknown", `${leg.side} ${fmt(leg.qty)}: outcome unknown (${message}). Will look it up before doing anything else.`);
        if (!(err instanceof VenueUncertainError)) throw err;
      }
      break;
    }
  }
  if ((await recentFailures(ctx)) >= MAX_CONSECUTIVE_FAILURES) {
    await halt(ctx, `${MAX_CONSECUTIVE_FAILURES} orders in a row were rejected or did not fill within the ${ctx.s.maxSlippageBps} bps price limit.`);
  }
  return placed;
}

// ── 7. Protective stop ───────────────────────────────────────────────────────

async function maintainStop(ctx: Ctx, qty: number, entryPrice: number | null) {
  const records = await ctx.store.listOrders(ctx.s.id, { kinds: ["stop"], statuses: ["open"] });
  const existing = await ctx.venue.getStops(ctx.s.venueSymbol);
  const wanted = ctx.s.hardStopPct != null && entryPrice != null ? hardStopFor(qty, entryPrice, ctx.s.hardStopPct) : null;

  const keep = wanted && existing.length === 1 && !stopNeedsReplace(existing[0], wanted, ctx.spec.qtyStep) ? existing[0] : null;
  let activeId: string | null = keep?.clientOrderId ?? null;
  if (wanted && !keep) {
    // Place the new stop before cancelling old ones so the position is never unprotected.
    const clientOrderId = ctx.venue.clientOrderId(`${ctx.s.id}:stop:${ctx.now.getTime()}:${randomUUID()}`);
    const row = await ctx.store.createOrder({
      sessionId: ctx.s.id,
      clientOrderId,
      kind: "stop",
      side: wanted.side,
      qty: wanted.qty,
      reduceOnly: true,
      limitPrice: null,
      triggerPrice: wanted.triggerPrice,
      refPrice: entryPrice,
      status: "pending",
    });
    try {
      const r = await ctx.venue.placeStop({ symbol: ctx.s.venueSymbol, side: wanted.side, qty: wanted.qty, triggerPrice: wanted.triggerPrice, clientOrderId });
      await ctx.store.updateOrder(row.id, { status: "open", exchangeOrderId: r.exchangeOrderId });
      await event(ctx, "info", "stop", `Protective stop: ${wanted.side} ${fmt(wanted.qty)} if price reaches ${fmt(wanted.triggerPrice)}.`);
      activeId = clientOrderId;
    } catch (err) {
      const rejected = err instanceof VenueRejectedError;
      const message = err instanceof Error ? err.message : String(err);
      await ctx.store.updateOrder(row.id, { status: rejected ? "rejected" : "unknown", error: message, accounted: rejected });
      await event(ctx, "error", "stop-failed", `Could not place the protective stop: ${message}. Keeping any existing stop; the position may be unprotected.`);
      return; // keep old stops rather than leave nothing
    }
  }
  for (const stop of existing) {
    if (stop.clientOrderId !== activeId) await ctx.venue.cancelStop(ctx.s.venueSymbol, stop);
  }
  for (const r of records) {
    if (r.clientOrderId !== activeId) await ctx.store.updateOrder(r.id, { status: "canceled", accounted: true });
  }
}

// ── Cycle ────────────────────────────────────────────────────────────────────

export async function runCycle(sessionId: string, deps: CycleDeps): Promise<CycleOutcome> {
  const now = deps.now?.() ?? new Date();
  const s0 = await deps.store.getSession(sessionId);
  if (!s0 || s0.status === "stopped") return { kind: "skipped", reason: "not active" };
  const spec = await deps.venue.getMarket(s0.venueSymbol);
  const ctx: Ctx = { s: s0, store: deps.store, venue: deps.venue, now, spec };

  await applyRequest(ctx, async () => (await deps.venue.getPosition(ctx.s.venueSymbol)).qty);

  if (!(await resolveUncertain(ctx))) {
    await ctx.store.updateSession(ctx.s.id, { lastCycleAt: now });
    return { kind: "skipped", reason: "waiting for order outcomes" };
  }

  let pos = await deps.venue.getPosition(ctx.s.venueSymbol);
  const [mark, account] = await Promise.all([deps.venue.getMarkPrice(ctx.s.venueSymbol), deps.venue.getAccount()]);

  // 3. Drift
  if (!sameQty(pos.qty, ctx.s.expectedQty, spec.qtyStep)) {
    const stopFilled = await accountStopFills(ctx);
    if (!sameQty(pos.qty, ctx.s.expectedQty, spec.qtyStep)) {
      if (ctx.s.status === "stopping") {
        // Already going flat: whatever the position is, closing it is right.
        await event(ctx, "warn", "drift", `Exchange holds ${fmt(pos.qty)}, expected ${fmt(ctx.s.expectedQty)}; closing what is there.`);
        ctx.s.expectedQty = pos.qty;
        await ctx.store.updateSession(ctx.s.id, { expectedQty: pos.qty });
      } else {
        await halt(ctx, `Position changed outside QuantBlocks: expected ${fmt(ctx.s.expectedQty)}, exchange holds ${fmt(pos.qty)}. This can be a manual trade or a liquidation. Check the account, then resume to accept the exchange position.`, { expected: ctx.s.expectedQty, actual: pos.qty });
      }
    } else if (stopFilled && ctx.s.status !== "stopping") {
      await halt(ctx, "The protective stop was hit. Review the strategy, then resume.");
    }
  }
  if (ctx.s.status === "halted") {
    await ctx.store.updateSession(ctx.s.id, { lastQty: pos.qty, lastEntryPrice: pos.entryPrice, lastMark: mark, lastEquity: account.equity, lastCycleAt: now });
    await maintainStop(ctx, pos.qty, pos.entryPrice);
    return { kind: "done", status: ctx.s.status, actual: pos.qty, target: null, ordersPlaced: 0 };
  }

  // 4. Daily loss limit
  const day = utcDayKey(now);
  if (ctx.s.dayKey !== day || ctx.s.dayStartEquity == null) {
    ctx.s.dayKey = day;
    ctx.s.dayStartEquity = account.equity;
  }
  const lossPct = dailyLossPct(ctx.s.dayStartEquity, account.equity);
  if (lossPct >= ctx.s.maxDailyLossPct && !["stopping", "stopped"].includes(ctx.s.status) && ctx.s.haltReason !== "Daily loss limit") {
    await setStatus(ctx, "stopping", { haltReason: "Daily loss limit" });
    await event(ctx, "error", "daily-loss", `Account is down ${lossPct.toFixed(2)}% today (limit ${ctx.s.maxDailyLossPct}%). Flattening and halting.`);
  }

  // 5 + 6. Target and orders
  const target = await computeTarget(ctx, pos.qty, mark, account.equity, pos.otherGrossNotional ?? 0);
  const ordersPlaced = await sendOrders(ctx, pos.qty, target, mark);
  if (ordersPlaced > 0) pos = await deps.venue.getPosition(ctx.s.venueSymbol);

  // 7. Stop
  await maintainStop(ctx, pos.qty, pos.entryPrice);

  // Stopping finishes once flat.
  if (ctx.s.status === "stopping" && sameQty(pos.qty, 0, spec.qtyStep)) {
    const halted = ctx.s.haltReason != null;
    await setStatus(ctx, halted ? "halted" : "stopped");
    await event(ctx, halted ? "error" : "info", halted ? "halted" : "stopped", halted ? `Flat. Halted: ${ctx.s.haltReason}.` : "Flat. Session stopped.");
  }

  await ctx.store.updateSession(ctx.s.id, {
    lastQty: pos.qty,
    lastEntryPrice: pos.entryPrice,
    lastMark: mark,
    lastEquity: account.equity,
    dayKey: ctx.s.dayKey,
    dayStartEquity: ctx.s.dayStartEquity,
    lastCycleAt: now,
  });
  return { kind: "done", status: ctx.s.status, actual: pos.qty, target, ordersPlaced };
}
