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

it("splits an existing paper trade and persists the breakeven exit of the remainder", async () => {
  saved.engineState.position = { side: "long", qty: 4, entryPrice: 100, entryTimeSec: 0,
    slPrice:90, tpPrice:105, stagedExit:{stop:90, first:105, final:120, firstFraction:0.5, moveToBreakeven:true} };
  saved.engineState.pendingActions = [];
  mocks.findTrade.mockResolvedValue({ id: "existing" });
  expect((await advanceSession("session", [{...bar,open:103,high:109,low:99}])).kind).toBe("advanced");
  expect(saved.engineState.position).toBeNull();
  expect(mocks.createTrades.mock.calls[0][0].data).toEqual([expect.objectContaining({qty:2,entryPrice:100,exitPrice:105,pnl:10})]);
  expect(mocks.closeTrade).toHaveBeenCalledWith({where:{id:"existing"},data:{qty:2,exitTime:bar.openTime,exitPrice:100,pnl:0}});
});
