import { describe, it, expect, beforeEach } from "vitest";
import { createInitialState, projectPosition, type EngineState } from "../lib/strategy/engine";
import { runCycle } from "../lib/live/executor";
import { MemoryLiveStore, type LiveSessionRow } from "../lib/live/store";
import { SimVenue } from "../lib/live/venues/sim-venue";
import { capTarget, planOrders, roundDownToStep, shadowIsCurrent, targetFromEngine } from "../lib/live/planner";
import { decryptCredentials, encryptCredentials } from "../lib/live/secrets";
import { venueSymbolFor } from "../lib/live/venues/ccxt-venue";
import { tokenMatches } from "../lib/live/config";
import { randomBytes } from "node:crypto";

const HOUR = 3_600_000;
const T0 = new Date("2026-12-04T10:00:30Z"); // 09:00 bar closed 30 s ago
const ARMED = new Date("2026-12-04T09:30:00Z");
const spec = { symbol: "BTC", qtyStep: 0.001, minQty: 0.001, minNotional: 10, maxLeverage: 50 };

function session(over: Partial<LiveSessionRow> = {}): LiveSessionRow {
  return {
    id: "L1",
    strategyId: "S1",
    accountId: "A1",
    shadowSessionId: "P1",
    instrument: "BTC-PERP-HL",
    timeframe: "1h",
    venueSymbol: "BTC/USDC:USDC",
    status: "warming",
    requestedAction: null,
    haltReason: null,
    qtyMultiplier: 1,
    allocationUsd: 10_000,
    maxNotionalUsd: 100_000,
    maxLeverage: 10,
    maxDailyLossPct: 5,
    hardStopPct: null,
    maxSlippageBps: 50,
    maxOrdersPerMinute: 6,
    armedAt: ARMED,
    expectedQty: 0,
    lastQty: 0,
    lastEntryPrice: null,
    lastMark: null,
    lastEquity: null,
    dayKey: null,
    dayStartEquity: null,
    lastCycleAt: null,
    lastError: null,
    createdAt: ARMED,
    updatedAt: ARMED,
    ...over,
  };
}

function engine(over: Partial<EngineState> = {}): EngineState {
  return { ...createInitialState(10_000), ...over };
}
const openLong = (qty: number) => engine({ pendingActions: [{ type: "OPEN", side: "long", qty, sourceNodeId: "n" }] });
const holding = (side: "long" | "short", qty: number, entryTimeSec = T0.getTime() / 1000 - 1800) =>
  engine({ position: { side, qty, entryPrice: 100, entryTimeSec, slPrice: null, tpPrice: null } });

let store: MemoryLiveStore;
let venue: SimVenue;
let now: Date;
const cycle = () => runCycle("L1", { store, venue, now: () => now });

function setup(s: Partial<LiveSessionRow>, state: EngineState, shadowOver: { barCursor?: Date; lastPrice?: number } = {}) {
  store = new MemoryLiveStore();
  venue = new SimVenue();
  now = T0;
  store.clock = () => now;
  store.sessions.set("L1", session(s));
  store.shadows.set("P1", {
    status: "running",
    barCursor: shadowOver.barCursor ?? new Date("2026-12-04T09:00:00Z"),
    lastPrice: shadowOver.lastPrice ?? 100,
    engineState: state,
    accountRules: {},
    strategyDeleted: false,
  });
}
const S = () => store.sessions.get("L1")!;

describe("planner", () => {
  it("rounds down to the step without float residue", () => {
    expect(roundDownToStep(0.12345, 0.001)).toBe(0.123);
    expect(roundDownToStep(0.3, 0.1)).toBe(0.3);
    expect(roundDownToStep(0.29, 0.25)).toBe(0.25);
  });
  it("flips with a reduce-only close followed by an open", () => {
    expect(planOrders(0.5, -0.3, spec, 100)).toEqual([
      { kind: "close", side: "sell", qty: 0.5, reduceOnly: true },
      { kind: "rebalance", side: "sell", qty: 0.3, reduceOnly: false },
    ]);
  });
  it("skips orders below the venue minimum notional", () => {
    expect(planOrders(0, 0.05, spec, 100)).toEqual([]); // $5 < $10
  });
  it("ignores engine positions opened before arming", () => {
    const t = targetFromEngine({ side: "long", qty: 1, entryPrice: 1, entryTimeSec: 10, slPrice: null, tpPrice: null }, 20, 1);
    expect(t.qty).toBe(0);
    expect(t.note).toMatch(/before the session was armed/);
  });
  it("caps by notional and by leverage", () => {
    const limits = { maxNotionalUsd: 1_000, maxLeverage: 2, maxSlippageBps: 50, hardStopPct: null };
    expect(capTarget({ qty: -50, note: null }, 100, 10_000, limits).qty).toBeCloseTo(-1000 / 100.5);
    expect(capTarget({ qty: 50, note: null }, 100, 300, limits).qty).toBeCloseTo(300 / 100.5);
  });
  it("treats signals as current only up to the next bar close plus grace", () => {
    const cursor = Date.parse("2026-12-04T09:00:00Z");
    expect(shadowIsCurrent(cursor, HOUR, Date.parse("2026-12-04T10:59:00Z"))).toBe(true);
    expect(shadowIsCurrent(cursor, HOUR, Date.parse("2026-12-04T11:10:00Z"))).toBe(false);
  });
});

describe("projectPosition", () => {
  it("applies queued orders so live does not act one bar late", () => {
    const p = projectPosition(openLong(2), 100, 1000);
    expect(p).toMatchObject({ side: "long", qty: 2, entryTimeSec: 1000 });
  });
  it("closes when the mark is through the engine's stop", () => {
    const st = engine({ position: { side: "long", qty: 1, entryPrice: 100, entryTimeSec: 1, slPrice: 95, tpPrice: null } });
    expect(projectPosition(st, 94, 2)).toBeNull();
    expect(projectPosition(st, 96, 2)).not.toBeNull();
  });
});

describe("executor", () => {
  beforeEach(() => setup({}, openLong(0.5)));

  it("enters on a fresh signal and tracks the expected position", async () => {
    const out = await cycle();
    expect(out).toMatchObject({ kind: "done", status: "running", actual: 0.5, ordersPlaced: 1 });
    expect(venue.position.qty).toBe(0.5);
    expect(S().expectedQty).toBe(0.5);
    expect(venue.placed[0]).toMatchObject({ side: "buy", qty: 0.5, reduceOnly: false });
    expect(venue.placed[0].limitPrice).toBeCloseTo(100.5);
    // Second cycle: nothing to do.
    expect((await cycle()) as { ordersPlaced: number }).toMatchObject({ ordersPlaced: 0 });
  });

  it("does not follow a position the strategy opened during warm-up", async () => {
    setup({}, holding("long", 0.5, ARMED.getTime() / 1000 - 3600));
    await cycle();
    expect(venue.placed).toHaveLength(0);
    expect(store.events.some((e) => /before the session was armed/.test(e.message))).toBe(true);
  });

  it("holds while signals are stale", async () => {
    setup({}, openLong(0.5), { barCursor: new Date(T0.getTime() - 4 * HOUR) });
    const out = await cycle();
    expect(out).toMatchObject({ status: "warming", ordersPlaced: 0 });
  });

  it("reverses with close then open", async () => {
    setup({ status: "running", expectedQty: 0.5 }, holding("short", 0.3));
    venue.position = { qty: 0.5, entryPrice: 100 };
    await cycle();
    expect(venue.placed.map((p) => [p.side, p.qty, p.reduceOnly])).toEqual([["sell", 0.5, true], ["sell", 0.3, false]]);
    expect(venue.position.qty).toBeCloseTo(-0.3);
    expect(S().expectedQty).toBeCloseTo(-0.3);
  });

  it("halts instead of trading when the exchange position changed outside QuantBlocks", async () => {
    await cycle();
    venue.position = { qty: 0.2, entryPrice: 100 }; // someone closed part by hand
    const out = await cycle();
    expect(out).toMatchObject({ status: "halted", ordersPlaced: 0 });
    expect(S().haltReason).toMatch(/outside QuantBlocks/);
    expect(venue.placed).toHaveLength(1);
  });

  it("looks up a timed-out order instead of resending it", async () => {
    venue.nextFault = "timeout-filled";
    await cycle();
    expect(store.orders[0].status).toBe("unknown");
    expect(venue.position.qty).toBe(0.5); // it did fill
    await cycle();
    expect(store.orders[0]).toMatchObject({ status: "filled", accounted: true });
    expect(venue.placed).toHaveLength(1); // no duplicate
    expect(S().expectedQty).toBe(0.5);
  });

  it("treats an order the exchange never saw as missing, then retries", async () => {
    venue.nextFault = "timeout-lost";
    await cycle();
    expect((await cycle()).kind).toBe("skipped"); // still within the lookup window
    now = new Date(T0.getTime() + 61_000);
    await cycle();
    expect(store.orders[0].status).toBe("missing");
    expect(venue.position.qty).toBe(0.5);
  });

  it("does not open the new side of a flip when the close only partly fills", async () => {
    setup({ status: "running", expectedQty: 0.5 }, holding("short", 0.3));
    venue.position = { qty: 0.5, entryPrice: 100 };
    venue.nextFault = { partial: 0.2 };
    await cycle();
    expect(venue.placed).toHaveLength(1);
    expect(venue.position.qty).toBeCloseTo(0.3);
    expect(S().expectedQty).toBeCloseTo(0.3);
  });

  it("caps the target at max notional", async () => {
    setup({ maxNotionalUsd: 20 }, openLong(0.5));
    await cycle();
    expect(venue.position.qty).toBe(0.199); // Rounded down at the worst permitted IOC price.
  });

  it("reserves capital already used by other account positions", async () => {
    setup({}, openLong(1));
    venue.equity = 10_000;
    venue.position.otherGrossNotional = 9_950;
    await cycle();
    expect(venue.position.qty).toBe(0.497);
  });

  it("flattens and halts at the daily loss limit", async () => {
    await cycle();
    venue.equity = 9_400; // -6% vs day start
    await cycle();
    expect(venue.position.qty).toBe(0);
    expect(S()).toMatchObject({ status: "halted", haltReason: "Daily loss limit" });
  });

  it("kill switch flattens, cancels the stop and halts", async () => {
    setup({ hardStopPct: 5 }, openLong(0.5));
    await cycle();
    expect(venue.stops).toHaveLength(1);
    expect(venue.stops[0]).toMatchObject({ side: "sell", qty: 0.5, triggerPrice: 95 });
    S().requestedAction = "kill";
    await cycle();
    expect(venue.position.qty).toBe(0);
    expect(venue.stops).toHaveLength(0);
    expect(S()).toMatchObject({ status: "halted", haltReason: "Kill switch" });
  });

  it("stop request ends in stopped once flat", async () => {
    await cycle();
    S().requestedAction = "stop";
    await cycle();
    expect(S().status).toBe("stopped");
    expect(venue.position.qty).toBe(0);
  });

  it("pause holds the position; resume accepts the exchange position", async () => {
    await cycle();
    S().requestedAction = "pause";
    await cycle();
    expect(S().status).toBe("paused");
    S().requestedAction = "resume";
    await cycle();
    expect(S().status).toBe("running");
  });

  it("halts after repeated rejections", async () => {
    for (let i = 0; i < 3; i++) {
      venue.nextFault = "reject";
      now = new Date(T0.getTime() + i * 20_000);
      await cycle();
    }
    expect(S().status).toBe("halted");
    expect(S().haltReason).toMatch(/3 orders in a row/);
  });

  it("refuses to add exposure when exchange and strategy prices disagree", async () => {
    setup({}, openLong(0.5), { lastPrice: 150 });
    await cycle();
    expect(venue.placed).toHaveLength(0);
  });

  it("replaces the protective stop when the position grows", async () => {
    setup({ hardStopPct: 5 }, openLong(0.5));
    await cycle();
    const first = venue.stops[0].exchangeOrderId;
    store.shadows.get("P1")!.engineState = holding("long", 0.8, T0.getTime() / 1000);
    await cycle();
    expect(venue.position.qty).toBeCloseTo(0.8);
    expect(venue.stops).toHaveLength(1);
    expect(venue.stops[0].exchangeOrderId).not.toBe(first);
    expect(venue.stops[0].qty).toBeCloseTo(0.8);
  });

  it("halts when the protective stop fills", async () => {
    setup({ hardStopPct: 5 }, openLong(0.5));
    await cycle();
    const stop = venue.stops[0];
    venue.stops = [];
    venue.applyFill(-0.5, 95);
    venue.orders.set(stop.clientOrderId!, { clientOrderId: stop.clientOrderId!, exchangeOrderId: stop.exchangeOrderId, status: "filled", filledQty: 0.5, avgPrice: 95, remainingQty: 0 });
    await cycle();
    expect(S()).toMatchObject({ status: "halted", expectedQty: 0 });
    expect(S().haltReason).toMatch(/protective stop/);
  });
});

describe("secrets and config", () => {
  it("round-trips credentials and rejects a wrong key", () => {
    const key = randomBytes(32);
    const env = encryptCredentials({ venue: "binance", apiKey: "k".repeat(20), apiSecret: "s".repeat(20) }, key);
    expect(JSON.stringify(env)).not.toContain("kkkk");
    expect(decryptCredentials(env, key)).toMatchObject({ apiKey: "k".repeat(20) });
    expect(() => decryptCredentials(env, randomBytes(32))).toThrow(/could not be decrypted/);
  });
  it("compares operator tokens safely", () => {
    expect(tokenMatches("a".repeat(20), "a".repeat(20))).toBe(true);
    expect(tokenMatches("b".repeat(20), "a".repeat(20))).toBe(false);
    expect(tokenMatches("short", "short")).toBe(false);
    expect(tokenMatches(null, "a".repeat(20))).toBe(false);
  });
  it("only trades the exchange the signals come from", () => {
    expect(venueSymbolFor("BTC-PERP-HL", "hyperliquid", "hyperliquid")).toEqual({ ok: true, symbol: "BTC/USDC:USDC" });
    expect(venueSymbolFor("BTC-PERP", "binance", "binance")).toEqual({ ok: true, symbol: "BTC/USDT:USDT" });
    expect(venueSymbolFor("BTC-PERP", "binance", "hyperliquid").ok).toBe(false);
  });
});

describe("shadow warm-up", () => {
  it("starts on a bar boundary so candles line up with the cursor", async () => {
    const { warmupStart } = await import("../lib/live/shadow");
    const start = warmupStart("1m", new Date("2026-12-03T03:43:14.063Z"));
    expect(start.getTime() % 60_000).toBe(0);
    expect(warmupStart("1h", new Date("2026-12-03T03:43:14.063Z")).getTime() % 3_600_000).toBe(0);
  });
});
