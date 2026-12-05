import { beforeEach, expect, it, vi } from "vitest";
import { createInitialState } from "../lib/strategy/engine";

const mocks = vi.hoisted(() => ({
  read: vi.fn(), transaction: vi.fn(), update: vi.fn(),
  findTrade: vi.fn(), closeTrade: vi.fn(), createTrades: vi.fn(),
}));
vi.mock("@/lib/prisma", () => ({ prisma: {
  paperSession: { findUnique: mocks.read }, $transaction: mocks.transaction,
} }));
import { advanceSession } from "../lib/paper/advance";

function initialSession() {
  const state = createInitialState();
  state.pendingActions = [{ type: "OPEN", side: "long", qty: 1, sourceNodeId: "test" }];
  return {
    id: "session", status: "running", updatedAt: new Date(0), barCursor: null as Date | null,
    equity: 10000, lastPrice: 100, engineState: state,
    strategy: { deletedAt: null, language: "graph", nodes: [
      { id: "volume", type: "volume", data: {}, position: { x: 0, y: 0 } },
      { id: "vwap", type: "indicator", data: { indicatorId: "vwap", params: { period: 1 } }, position: { x: 0, y: 0 } },
    ], edges: [] },
  };
}
let saved = initialSession();
const tx = {
  paperSession: { updateMany: mocks.update },
  paperTrade: { findFirst: mocks.findTrade, update: mocks.closeTrade, createMany: mocks.createTrades },
};
const bar = { openTime: new Date(1000), open: 100, high: 110, low: 90, close: 100, volume: 42 };

beforeEach(() => {
  vi.resetAllMocks();
  saved = initialSession();
  mocks.read.mockImplementation(async () => structuredClone(saved));
  mocks.update.mockImplementation(async ({ data }) => { Object.assign(saved, data); return { count: 1 }; });
  mocks.createTrades.mockResolvedValue({ count: 1 });
  // Transactional storage double: failed callbacks roll back the session row.
  mocks.transaction.mockImplementation(async (fn: (client: typeof tx) => Promise<unknown>) => {
    const before = structuredClone(saved);
    try { return await fn(tx); } catch (error) { saved = before; throw error; }
  });
});

it("passes real volume to paper indicators and commits fills with the cursor", async () => {
  expect((await advanceSession("session", [bar])).kind).toBe("advanced");
  expect(saved.engineState.nodeValues.volume).toBe(42);
  expect(saved.engineState.nodeValues.vwap).toBe(100);
  expect(saved.barCursor).toEqual(bar.openTime);
  expect(mocks.createTrades).toHaveBeenCalledOnce();
  expect((await advanceSession("session", [bar])).kind).toBe("noop");
  expect(mocks.createTrades).toHaveBeenCalledOnce();
});

it("rolls back a failed trade insert so retry processes the same candle", async () => {
  mocks.createTrades.mockRejectedValueOnce(new Error("write failed"));
  await expect(advanceSession("session", [bar])).rejects.toThrow("write failed");
  expect(saved.barCursor).toBeNull();
  expect(saved.engineState.position).toBeNull();
  expect((await advanceSession("session", [bar])).kind).toBe("advanced");
  expect(saved.engineState.position?.entryPrice).toBe(100);
  expect(mocks.createTrades).toHaveBeenCalledTimes(2);
});

it("does not persist trades when the optimistic lock loses", async () => {
  mocks.update.mockResolvedValue({ count: 0 });
  expect(await advanceSession("session", [bar])).toEqual({ kind: "skipped", reason: "lock-lost-all-retries" });
  expect(mocks.createTrades).not.toHaveBeenCalled();
  expect(saved.barCursor).toBeNull();
});

it("rolls back the cursor if closing the previously persisted trade fails", async () => {
  saved.engineState.position = { side: "long", qty: 1, entryPrice: 100, entryTimeSec: 0, slPrice: 95, tpPrice: null };
  saved.engineState.pendingActions = [];
  mocks.findTrade.mockResolvedValue({ id: "existing" });
  mocks.closeTrade.mockRejectedValueOnce(new Error("close failed"));
  await expect(advanceSession("session", [bar])).rejects.toThrow("close failed");
  expect(saved.barCursor).toBeNull();
  expect(saved.engineState.position).not.toBeNull();
  expect((await advanceSession("session", [bar])).kind).toBe("advanced");
  expect(saved.engineState.position).toBeNull();
  expect(mocks.closeTrade).toHaveBeenLastCalledWith({ where: { id: "existing" }, data: { qty: 1, exitTime: bar.openTime, exitPrice: 95, pnl: -5 } });
});

it("closes an existing paper trade once when a staged exit fills both legs in one bar", async () => {
  saved.engineState.position = { side: "long", qty: 4, entryPrice: 100, entryTimeSec: 0,
    slPrice:90, tpPrice:105, stagedExit:{stop:90, first:105, final:120, firstFraction:0.5, moveToBreakeven:true} };
  saved.engineState.pendingActions = [];
  mocks.findTrade.mockResolvedValue({ id: "existing", fills: null });
  expect((await advanceSession("session", [{...bar,open:103,high:109,low:99}])).kind).toBe("advanced");
  expect(saved.engineState.position).toBeNull();
  expect(mocks.createTrades).not.toHaveBeenCalled();
  const t = bar.openTime.toISOString();
  expect(mocks.closeTrade).toHaveBeenCalledOnce();
  expect(mocks.closeTrade).toHaveBeenCalledWith({ where: { id: "existing" }, data: {
    qty: 4, exitTime: bar.openTime, exitPrice: 102.5, pnl: 10,
    fills: [
      { time: t, price: 105, qty: 2, pnl: 10, kind: "takeProfit" },
      { time: t, price: 100, qty: 2, pnl: 0, kind: "stopLoss" },
    ],
  } });
  expect(saved.engineState.performance).toMatchObject({ closedTrades: 1, winningTrades: 1 });
});

it("keeps a staged exit as one trade when its fills land in different polls", async () => {
  saved.engineState.position = { side: "long", qty: 4, entryPrice: 100, entryTimeSec: 0,
    slPrice:90, tpPrice:105, stagedExit:{stop:90, first:105, final:120, firstFraction:0.5, moveToBreakeven:true} };
  saved.engineState.pendingActions = [];
  mocks.findTrade.mockResolvedValue({ id: "existing", fills: null });
  // First target only: the row stays open and keeps the fill.
  expect((await advanceSession("session", [{...bar,open:102,high:106,low:101,close:104}])).kind).toBe("advanced");
  expect(saved.engineState.position?.qty).toBe(2);
  const first = { time: bar.openTime.toISOString(), price: 105, qty: 2, pnl: 10, kind: "takeProfit" };
  expect(mocks.closeTrade).toHaveBeenLastCalledWith({ where: { id: "existing" }, data: { fills: [first] } });
  expect(saved.engineState.performance).toMatchObject({ closedTrades: 0, openPositionPnl: 10 });

  // Final target next poll: one closed trade with both fills.
  mocks.findTrade.mockResolvedValue({ id: "existing", fills: [first] });
  const next = { ...bar, openTime: new Date(2000), open: 115, high: 121, low: 114, close: 119 };
  expect((await advanceSession("session", [next])).kind).toBe("advanced");
  expect(saved.engineState.position).toBeNull();
  expect(mocks.closeTrade).toHaveBeenLastCalledWith({ where: { id: "existing" }, data: {
    qty: 4, exitTime: next.openTime, exitPrice: 112.5, pnl: 50,
    fills: [first, { time: next.openTime.toISOString(), price: 120, qty: 2, pnl: 40, kind: "takeProfit" }],
  } });
  expect(mocks.createTrades).not.toHaveBeenCalled();
  expect(saved.engineState.performance).toMatchObject({ closedTrades: 1, winningTrades: 1, grossProfit: 50 });
});
