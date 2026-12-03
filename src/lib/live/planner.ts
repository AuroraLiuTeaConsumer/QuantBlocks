/**
 * Live trading — pure decision logic. No I/O here, so every rule is unit-tested.
 *
 * Model: the strategy engine (via the shadow paper session) says what position
 * it wants; we compare that TARGET with what the exchange ACTUALLY holds and
 * send only the difference. Missed fills and restarts heal themselves on the
 * next cycle instead of compounding.
 */

import type { PositionState } from "@/lib/strategy/engine";
import type { MarketSpec } from "./types";

export interface Limits {
  maxNotionalUsd: number;
  maxLeverage: number;
  strategyLeverage?: number;
  maxSlippageBps: number;
  hardStopPct: number | null;
}

export interface Target {
  /** Signed base-asset quantity. */
  qty: number;
  note: string | null;
}

const EPS = 1e-12;

export function sign(x: number): -1 | 0 | 1 {
  return x > EPS ? 1 : x < -EPS ? -1 : 0;
}

/** Round a positive quantity DOWN to the venue's step, avoiding float residue. */
export function roundDownToStep(qty: number, step: number): number {
  if (!(step > 0)) return qty;
  const units = Math.floor(qty / step + 1e-9);
  const rounded = Number((units * step).toPrecision(15));
  return rounded <= qty ? rounded : Number(((units - 1) * step).toPrecision(15));
}

/**
 * What the engine wants, in signed base units. Positions the engine opened
 * before the session was armed are ignored: going live must never jump into
 * the middle of a trade decided during warm-up replay.
 */
export function targetFromEngine(
  projected: PositionState | null,
  armedAtSec: number,
  qtyMultiplier: number,
): Target {
  if (!projected) return { qty: 0, note: null };
  if (projected.entryTimeSec < armedAtSec) {
    return { qty: 0, note: "Strategy holds a position opened before the session was armed; waiting for a fresh entry." };
  }
  const dir = projected.side === "long" ? 1 : -1;
  return { qty: dir * projected.qty * qtyMultiplier, note: null };
}

/** Clip the target to the notional and leverage caps. Never flips the sign. */
export function capTarget(target: Target, mark: number, equity: number, limits: Limits): Target {
  const s = sign(target.qty);
  if (s === 0) return target;
  const worstPrice = mark * (1 + limits.maxSlippageBps / 10_000);
  const byNotional = limits.maxNotionalUsd / worstPrice;
  const leverage = Math.min(limits.strategyLeverage ?? 1, limits.maxLeverage);
  const byLeverage = equity > 0 ? equity * leverage / worstPrice : 0;
  const cap = Math.min(byNotional, byLeverage);
  if (Math.abs(target.qty) <= cap) return target;
  const which = byNotional <= byLeverage ? `max notional $${limits.maxNotionalUsd}` : `max leverage ${leverage}x`;
  return { qty: s * cap, note: `Target ${Math.abs(target.qty)} capped to ${cap.toPrecision(6)} by ${which}.` };
}

export interface PlannedOrder {
  kind: "close" | "rebalance";
  side: "buy" | "sell";
  qty: number;
  reduceOnly: boolean;
}

/**
 * Orders that move `actual` to `target`. A sign flip becomes a reduce-only
 * close followed by a fresh open, so a rejected open can never leave a
 * position larger than intended.
 */
export function planOrders(actual: number, target: number, spec: MarketSpec, mark: number): PlannedOrder[] {
  const tol = spec.qtyStep / 2;
  if (Math.abs(target - actual) < tol) return [];
  const orders: PlannedOrder[] = [];
  const sa = sign(actual);
  const st = sign(target);
  const opening = (qty: number, dir: 1 | -1) => {
    const q = roundDownToStep(qty, spec.qtyStep);
    if (q < spec.minQty || q * mark < spec.minNotional) return;
    orders.push({ kind: "rebalance", side: dir > 0 ? "buy" : "sell", qty: q, reduceOnly: false });
  };

  if (sa !== 0 && st !== sa) {
    // Close (and maybe reverse). The close uses the exact venue quantity.
    orders.push({ kind: "close", side: sa > 0 ? "sell" : "buy", qty: Math.abs(actual), reduceOnly: true });
    if (st !== 0) opening(Math.abs(target), st as 1 | -1);
    return orders;
  }
  if (sa === 0) {
    opening(Math.abs(target), st as 1 | -1);
    return orders;
  }
  // Same direction: grow or shrink.
  if (Math.abs(target) > Math.abs(actual)) {
    opening(Math.abs(target) - Math.abs(actual), sa);
  } else {
    const q = roundDownToStep(Math.abs(actual) - Math.abs(target), spec.qtyStep);
    if (q >= spec.minQty) orders.push({ kind: "rebalance", side: sa > 0 ? "sell" : "buy", qty: q, reduceOnly: true });
  }
  return orders;
}

/** Worst acceptable price for an IOC order: mark ± slippage budget. */
export function iocLimitPrice(side: "buy" | "sell", mark: number, slippageBps: number): number {
  const f = slippageBps / 10_000;
  return side === "buy" ? mark * (1 + f) : mark * (1 - f);
}

/** Protective stop for a signed position. */
export function hardStopFor(
  qty: number,
  entryPrice: number,
  hardStopPct: number,
): { side: "buy" | "sell"; triggerPrice: number; qty: number } | null {
  const s = sign(qty);
  if (s === 0 || !(entryPrice > 0) || !(hardStopPct > 0)) return null;
  return {
    side: s > 0 ? "sell" : "buy",
    triggerPrice: s > 0 ? entryPrice * (1 - hardStopPct / 100) : entryPrice * (1 + hardStopPct / 100),
    qty: Math.abs(qty),
  };
}

/** True when a resting stop no longer matches the position it protects. */
export function stopNeedsReplace(
  existing: { qty: number; triggerPrice: number; side: "buy" | "sell" },
  wanted: { qty: number; triggerPrice: number; side: "buy" | "sell" },
  qtyStep: number,
): boolean {
  return (
    existing.side !== wanted.side ||
    Math.abs(existing.qty - wanted.qty) >= qtyStep / 2 ||
    Math.abs(existing.triggerPrice - wanted.triggerPrice) / wanted.triggerPrice > 0.001
  );
}

export function utcDayKey(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function dailyLossPct(dayStartEquity: number, equity: number): number {
  return dayStartEquity > 0 ? ((dayStartEquity - equity) * 100) / dayStartEquity : 0;
}

/**
 * The shadow engine is current when its last processed bar is the most
 * recently CLOSED bar. `barCursor` is that bar's open time, so the next bar
 * closes at cursor + 2·tf; allow a grace period for data to arrive.
 */
export function shadowIsCurrent(barCursorMs: number | null, timeframeMs: number, nowMs: number): boolean {
  if (barCursorMs == null) return false;
  const grace = Math.max(90_000, timeframeMs * 0.1);
  return nowMs <= barCursorMs + 2 * timeframeMs + grace;
}

/** Positions match when they differ by less than half a quantity step. */
export function sameQty(a: number, b: number, qtyStep: number): boolean {
  return Math.abs(a - b) < Math.max(qtyStep / 2, EPS);
}
