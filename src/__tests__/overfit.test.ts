import { describe, expect, it } from "vitest";
import { annualised, compareRows, splitFromEquity, verdictFor, type SplitLike } from "@/lib/backtest/overfit";

function split(trainSharpe: number, testSharpe: number, extra: Record<string, unknown> = {}): SplitLike {
  return {
    trainFraction: 0.7,
    splitTime: "2026-03-01T00:00:00.000Z",
    train: {
      startTime: "2025-03-01T00:00:00.000Z",
      endTime: "2026-03-01T00:00:00.000Z",
      barCount: 700,
      metrics: { sharpe: trainSharpe, totalReturnPct: 20, maxDrawdownPct: 6, winRate: 0.7, profitFactor: 1.8, numberOfTrades: 40, ...extra },
    },
    test: {
      startTime: "2026-03-01T00:00:00.000Z",
      endTime: "2026-08-01T00:00:00.000Z",
      barCount: 300,
      metrics: { sharpe: testSharpe, totalReturnPct: 3, maxDrawdownPct: 9, winRate: 0.55, profitFactor: 1.1, numberOfTrades: 15, ...extra },
    },
  };
}

describe("verdictFor", () => {
  it("reports a missing split as neutral with the server's reason", () => {
    const v = verdictFor(null, "Only 40 bars");
    expect(v.level).toBe("neutral");
    expect(v.body).toBe("Only 40 bars");
  });

  it("fails when out-of-sample Sharpe turns non-positive", () => {
    expect(verdictFor(split(0.79, -2.06)).level).toBe("fail");
    expect(verdictFor(split(0.79, -2.06)).stat).toBe("Fails OOS");
  });

  it("warns at a 50%+ Sharpe drop and reports the drop", () => {
    const v = verdictFor(split(1.84, 0.62));
    expect(v.level).toBe("warn");
    expect(v.stat).toBe("OOS −66%");
  });

  it("flags moderate decay and passes a strategy that holds up", () => {
    expect(verdictFor(split(1.0, 0.7)).level).toBe("decay");
    expect(verdictFor(split(1.0, 0.95)).level).toBe("ok");
    expect(verdictFor(split(0.13, 0.42)).level).toBe("ok");
  });

  it("does not judge without an in-sample edge or with too few test trades", () => {
    expect(verdictFor(split(-0.5, 0.2)).level).toBe("neutral");
    expect(verdictFor(split(1.5, 0.2, { numberOfTrades: 2 })).stat).toBe("Too few OOS trades");
  });
});

describe("compareRows", () => {
  it("annualises returns so windows of different length compare", () => {
    const rows = compareRows(split(1.84, 0.62));
    const ann = rows.find((r) => r.key === "ann")!;
    expect(ann).toBeDefined();
    expect(ann.tone).toBe("worse");
    const dd = rows.find((r) => r.key === "dd")!;
    expect(dd.is).toBe("−6.0%");
    expect(dd.oos).toBe("−9.0%");
    expect(dd.tone).toBe("worse");
    expect(rows.find((r) => r.key === "win")!.change).toBe("−15.0 pts");
  });

  it("marks a sign flip instead of a meaningless percentage", () => {
    const sharpe = compareRows(split(0.79, -2.06)).find((r) => r.key === "sharpe")!;
    expect(sharpe.change).toBe("flips");
    expect(sharpe.tone).toBe("worse");
  });

  it("annualised() refuses windows shorter than 20 days", () => {
    expect(annualised({ startTime: "2026-01-01", endTime: "2026-01-10", barCount: 9, metrics: { totalReturnPct: 5 } })).toBeNull();
  });
});

describe("splitFromEquity", () => {
  const day = 86_400_000;
  const curve = (n: number, f: (i: number) => number) =>
    Array.from({ length: n }, (_, i) => ({ time: new Date(Date.UTC(2025, 0, 1) + i * day).toISOString(), equity: f(i) }));

  it("returns null for curves too short to hold out data", () => {
    expect(splitFromEquity(curve(40, (i) => 100 + i), 0.7)).toBeNull();
  });

  it("scores each segment from its own bars", () => {
    // Rising in-sample, falling out-of-sample.
    const eq = curve(200, (i) => (i < 140 ? 100 + i + (i % 3) : 240 - (i - 140) * 1.5 + (i % 3)));
    const s = splitFromEquity(eq, 0.7, [eq[10].time, eq[150].time, eq[160].time])!;
    expect(s).not.toBeNull();
    expect(s.train.metrics!.totalReturnPct as number).toBeGreaterThan(0);
    expect(s.test.metrics!.totalReturnPct as number).toBeLessThan(0);
    expect(s.train.tradeCount).toBe(1);
    expect(s.test.tradeCount).toBe(2);
    expect(new Date(s.splitTime).getTime()).toBe(new Date(eq[140].time).getTime());
  });
});
