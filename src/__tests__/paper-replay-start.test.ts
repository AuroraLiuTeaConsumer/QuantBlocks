import { expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/strategies/[id]/paper/start/route";
import { contiguousBars } from "@/lib/market-data/live/ordered-bars";

const { load, create } = vi.hoisted(() => ({ load: vi.fn(), create: vi.fn() }));
vi.mock("@/lib/backtest/data-loader", () => ({ getBacktestDataLoader: () => ({ load }) }));
vi.mock("@/lib/redis/client", () => ({ isWorkerAlive: async () => false }));
vi.mock("@/lib/prisma", () => ({ prisma: {
  strategy: { findFirst: async () => ({ instrument: "BTC-PERP", timeframe: "1d", language: "graph" }) },
  paperSession: { findFirst: async () => null, create },
} }));

it.each(["2021-01-01T00:00:00Z", "2020-12-31T18:30:00Z"])(
  "starts with the first eligible open and consumes that bar exactly once from %s",
  async replayFrom => {
    const first = { time: "2021-01-01T00:00:00Z", open: 28948.19, close: 29337.16 };
    load.mockResolvedValue({ candles: [first, { time: "2021-01-02T00:00:00Z", open: 29400, close: 31000 }] });
    create.mockImplementation(async ({ data }) => ({ ...data, id: "paper", updatedAt: new Date() }));
    const response = await POST(new NextRequest("http://localhost/paper/start", {
      method: "POST", body: JSON.stringify({ replayFrom }),
    }), { params: Promise.resolve({ id: "strategy" }) });
    expect(response.status).toBe(200);
    const snapshot = await response.json();
    expect(snapshot.lastPrice).toBe(first.open);
    const bars = [{ openTime: new Date(first.time) }];
    expect(contiguousBars(bars, new Date(snapshot.barCursor), 86_400_000)).toEqual(bars);
    expect(contiguousBars(bars, bars[0].openTime, 86_400_000)).toEqual([]);
  },
);
