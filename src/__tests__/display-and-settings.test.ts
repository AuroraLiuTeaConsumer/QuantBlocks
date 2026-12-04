import { describe, expect, it } from "vitest";
import { downsampleEquity, displayLog } from "@/lib/backtest/downsample";
import { backtestSettingsSchema, runOptionsToSettings, settingsToRunOptions } from "@/lib/backtest/settings";

describe("downsampleEquity", () => {
  const pts = Array.from({ length: 24000 }, (_, i) => ({ time: String(i), equity: 1000 + Math.sin(i / 37) * 50 + (i === 12345 ? -400 : 0) + (i === 777 ? 300 : 0) }));
  it("bounds the size and keeps first, last, global peak and trough in order", () => {
    const out = downsampleEquity(pts, 2000);
    expect(out.length).toBeLessThanOrEqual(2000);
    expect(out[0]).toBe(pts[0]);
    expect(out.at(-1)).toBe(pts.at(-1));
    expect(Math.min(...out.map((p) => p.equity))).toBe(Math.min(...pts.map((p) => p.equity)));
    expect(Math.max(...out.map((p) => p.equity))).toBe(Math.max(...pts.map((p) => p.equity)));
    const times = out.map((p) => Number(p.time));
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });
  it("leaves short curves untouched and drops debug events from logs", () => {
    expect(downsampleEquity(pts.slice(0, 10))).toHaveLength(10);
    expect(displayLog({ debugEvents: [1], equityCurve: pts })).toMatchObject({ equityCurvePoints: 24000 });
    expect(displayLog({ debugEvents: [1] })).not.toHaveProperty("debugEvents");
  });
});

describe("backtest settings", () => {
  it("round-trips inclusive dates through run options", () => {
    const s = { initialCapital: 20000, feeBps: 4, fromDate: "2026-08-01", toDate: "2026-12-04", trainFraction: 0.7 };
    const o = settingsToRunOptions(s);
    expect(o.endTime).toBe("2026-12-05T00:00:00.000Z");
    expect(runOptionsToSettings(o)).toEqual(s);
  });
  it("rejects an inverted period", () => {
    expect(backtestSettingsSchema.safeParse({ fromDate: "2026-12-05", toDate: "2026-12-04" }).success).toBe(false);
  });
});
