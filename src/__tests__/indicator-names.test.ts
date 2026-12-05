import { describe, expect, it } from "vitest";
import { conciseName, paramList, paramValues, parseIndicatorLabel, splitRule } from "@/lib/indicators/names";

describe("indicator names", () => {
  it("keeps parameters and detail clauses out of the name", () => {
    expect(conciseName("Weekly Value Area False Break")).toBe("Weekly Value Area False Break");
    expect(conciseName("Value Area False Break (bin_size 10, wait_bars 8)")).toBe("Value Area False Break");
    expect(conciseName("RSI Divergence with volume filter")).toBe("RSI Divergence");
    expect(conciseName("Breakout - 20-bar high with 2x volume")).toBe("Breakout");
    expect(conciseName("20-bar Donchian Breakout")).toBe("Donchian Breakout");
    expect(conciseName("SMA")).toBe("SMA");
    expect(conciseName("On Balance Volume")).toBe("On Balance Volume");
  });

  it("parses legend labels into name and params", () => {
    const l = parseIndicatorLabel("SMA (period 20, field close)");
    expect(l).toEqual({ name: "SMA", params: [["period", "20"], ["field", "close"]] });
    expect(paramValues(l.params)).toBe("20 close");
    expect(paramList(l.params)).toBe("period 20 · field close");
    expect(parseIndicatorLabel("Volume")).toEqual({ name: "Volume", params: [] });
  });

  it("splits recorded rules", () => {
    const parts = splitRule("Weekly Value Area False Break(bin_size:10, wait_bars:8, volume_mult:2) > 0");
    expect(parts).toEqual([
      { kind: "indicator", name: "Weekly Value Area False Break", params: [["bin_size", "10"], ["wait_bars", "8"], ["volume_mult", "2"]] },
      { kind: "text", text: " > 0" },
    ]);
    const cross = splitRule("SMA(period:50) crosses above SMA(period:200) AND RSI(14) < 30");
    expect(cross.map((p) => (p.kind === "text" ? p.text : `[${p.name}]`)).join("")).toBe("[SMA] crosses above [SMA] AND RSI(14) < 30");
    expect(splitRule("price.close > 100")).toEqual([{ kind: "text", text: "price.close > 100" }]);
    expect(splitRule("NOT (ATR(default) > 5)")[1]).toEqual({ kind: "indicator", name: "ATR", params: [] });
  });
});
