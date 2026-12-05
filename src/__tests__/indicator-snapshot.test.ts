import { describe, expect, it } from "vitest";
import { changedSinceRun, indicatorSnapshot } from "@/lib/backtest/indicator-snapshot";

describe("indicator snapshot", () => {
  const nodes = [
    { id: "n1", type: "indicator", data: { indicatorId: "sma", params: { period: 200, field: "close" } } },
    { id: "n2", type: "rsi", data: { period: 14 } },
    { id: "n3", type: "compare", data: { op: ">" } },
  ];
  it("records indicator parameters by node", () => {
    expect(indicatorSnapshot(nodes)).toEqual({ n1: { period: 200, field: "close" }, n2: { period: 14 } });
  });
  it("tells which indicators changed since the run", () => {
    const snap = indicatorSnapshot(nodes);
    expect(changedSinceRun(snap, "n1", { period: 200, field: "close" })).toBe(false);
    expect(changedSinceRun(snap, "n1", { period: 150, field: "close" })).toBe(true);
    expect(changedSinceRun(snap, "n9", { period: 5 })).toBe(true);
    expect(changedSinceRun(null, "n1", { period: 200 })).toBeNull();
  });
});
