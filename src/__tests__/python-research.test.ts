import { afterEach, describe, expect, it, vi } from "vitest";
import { runCustomIndicators, createPythonPortfolio } from "../lib/python/research";
import { runPythonStrategy } from "../lib/python/run-strategy";
import { INDICATOR_TEMPLATE, type CustomIndicator } from "../lib/indicators/custom-schema";
import type { Panel } from "../lib/backtest/panel";
const def: CustomIndicator = {
  id: "my_sma",
  name: "SMA",
  code: INDICATOR_TEMPLATE,
  outputs: ["value"],
  pane: "overlay",
  params: { period: 2 },
};
const bars = [10, 20, 30, 40, 50].map((close, i) => ({
  time: new Date(Date.UTC(2026, 0, i + 1)).toISOString(),
  open: close,
  high: close,
  low: close,
  close,
  volume: 10,
}));
const panel: Panel = {
  exchange: "binance",
  timeframe: "1d",
  timeframeMs: 86400000,
  timeline: bars.map((b) => b.time),
  symbols: ["A", "B"],
  series: Object.fromEntries(
    ["A", "B"].map((symbol) => [
      symbol,
      { symbol, bars, firstBarIndex: 0, lastBarIndex: 4, coverage: 1, barCount: 5 },
    ]),
  ),
};
afterEach(() => vi.unstubAllEnvs());
describe("Python research integration", () => {
  it("keeps execution opt-in", async () => {
    vi.stubEnv("QUANTBLOCKS_ENABLE_PYTHON", "0");
    await expect(runCustomIndicators([def], bars)).rejects.toThrow("disabled");
  });
  it("computes causal indicator outputs, resets at gaps and rejects nonfinite output", async () => {
    vi.stubEnv("QUANTBLOCKS_ENABLE_PYTHON", "1");
    const values = await runCustomIndicators([def], bars);
    expect(values.my_sma.map((r) => r.value)).toEqual([null, 15, 25, 35, 45]);
    expect(
      (await runCustomIndicators([def], [bars[0], null, bars[1], bars[2]])).my_sma.map(
        (r) => r.value,
      ),
    ).toEqual([null, null, null, 25]);
    await expect(
      runCustomIndicators(
        [{ ...def, code: 'def update(bar,state,params):\n return {"value": float("inf")}, {}' }],
        bars,
      ),
    ).rejects.toThrow("finite");
  });
  it("makes attached indicators available to single-market Python strategies", async () => {
    vi.stubEnv("QUANTBLOCKS_ENABLE_PYTHON", "1");
    const out = await runPythonStrategy(
      'def generate_signals(bars):\n values = indicator("my_sma", bars)\n return [{"action":"long","qty":1} if v["value"] is not None else None for v in values]',
      bars,
      { indicators: [def] },
    );
    expect(out.actions[0]).toEqual([]);
    expect(out.actions[1][0].type).toBe("OPEN");
  });
  it("passes indicator-computed account fractions from Python to the fill engine", async () => {
    vi.stubEnv("QUANTBLOCKS_ENABLE_PYTHON", "1");
    const out = await runPythonStrategy(
      'def generate_signals(bars):\n values = indicator("my_sma", bars)\n return [{"action":"short","equity_fraction":v["value"]/100} if v["value"] is not None else None for v in values]',
      bars, { indicators: [def] },
    );
    expect(out.actions[0]).toEqual([]);
    expect(out.actions.slice(1).map(a => a[0])).toEqual([0.15, 0.25, 0.35, 0.45].map(equityFraction =>
      expect.objectContaining({ type: "OPEN", side: "short", qtyType: "fullEquity", equityFraction })));
  });
  it("feeds only history to portfolio code and enforces exposure limits", async () => {
    vi.stubEnv("QUANTBLOCKS_ENABLE_PYTHON", "1");
    const p = {
      code: 'def decide(history):\n assert len(history["A"]) < 6\n value = indicator("my_sma", history["A"])[-1]["value"]\n return {"A":0.5,"B":-0.5} if value else {}',
      indicators: [def],
      warmupBars: 1,
      rebalanceEvery: 2,
    };
    const s = await createPythonPortfolio(panel, p);
    expect(
      s.decide({
        index: 1,
        time: bars[1].time,
        panel,
        positions: {},
        equity: 100,
        tradable: ["A", "B"],
      })?.weights,
    ).toEqual({ A: 0.5, B: -0.5 });
    expect(
      s.decide({
        index: 2,
        time: bars[2].time,
        panel,
        positions: {},
        equity: 100,
        tradable: ["A", "B"],
      }),
    ).toBeNull();
    await expect(
      createPythonPortfolio(panel, { ...p, code: 'def decide(history):\n return {"A":2}' }),
    ).rejects.toThrow("cap");
  });
});
