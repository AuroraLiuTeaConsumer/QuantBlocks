import { describe, expect, it, vi } from "vitest";
import { chartWindow } from "../lib/market-data/chart-window";
import { resolveStrategyBars } from "../lib/market-data/strategy-bars";

const { queryCandles } = vi.hoisted(() => ({ queryCandles: vi.fn() }));
vi.mock("../lib/market-data/storage/timescale.repo", () => ({
  getTimescaleRepo: () => ({ queryCandles }),
}));

describe("30-minute chart candles", () => {
  const step = 1_800_000;
  const iso = (ms: number) => new Date(ms).toISOString();

  it("preserves individual OHLCV and timestamp on a 24,000-slot run", async () => {
    const end = 24_000 * step;
    queryCandles.mockImplementation(async ({ startTime, endTime }: { startTime: Date; endTime: Date }) =>
      Array.from({length: (+endTime - +startTime) / step}, (_, i) => ({
        openTime: new Date(+startTime + i * step), open: i, low: i - 1, high: i + 2, close: i + 1, volume: 7,
      })));
    const result = await resolveStrategyBars({ instrument: "BTC-PERP", timeframe: "30m" },
      { timeframe: "30m", start: iso(0), end: iso(end), limit: 2000 });
    expect(result.bars).toHaveLength(2000);
    expect(result.bars[0].time).toBe(22_000 * step / 1000);
    expect(result.bars[1]).toEqual({time: 22_001 * step / 1000, open: 1, low: 0, high: 3, close: 2, volume: 7});
    expect(result.bars.at(-1)?.time).toBe((end - step) / 1000);
  });

  it("keeps adjacent pages contiguous including a partial first page", () => {
    const start = iso(0), end = iso(4001 * step - 1);
    const windows = [2, 1, 0].map(page => chartWindow(start, end, "30m", page)!);
    expect(windows[0]).toMatchObject({start, end: iso(step - 1), pages: 3});
    expect(windows[2].end).toBe(end);
    for (const [index, window] of windows.slice(1).entries()) {
      expect(Date.parse(window.start)).toBe(Date.parse(windows[index].end) + 1);
    }
  });
});
