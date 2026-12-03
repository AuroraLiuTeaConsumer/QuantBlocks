import { describe, expect, it, vi } from "vitest";
import { pythonToGraph } from "@/lib/strategy/python-source";
import { ruleSignals } from "@/lib/python/rule-signals";
import { runSignalBacktest, DEFAULT_CONFIG } from "@/lib/backtest/backtest";
import type { Strategy } from "@prisma/client";
import {
  currentDraft,
  executablePatch,
  materiallyChanges,
  matchesInstrument,
  resolveSelection,
  savedSelection,
  updateDraft,
  type Reply,
} from "@/lib/ai/builder-workflow";
import { DEFAULT_CUSTOM_PORTFOLIO } from "@/lib/strategy/cross-market/custom";
vi.mock("@/lib/ai/custom-indicators", () => ({ aiCustomIndicators: async () => [] }));
const btc = {
  id: "qa",
  instrument: "BTC-PERP",
  timeframe: "15m",
  language: "graph",
  nodes: [],
  edges: [],
  updatedAt: new Date(),
  customIndicators: [],
} as unknown as Strategy;
const rules: Reply = {
  message: "RSI long",
  action: "build",
  draftUpdate: {
    direction: "long",
    entryConditions: [
      {
        type: "indicator_threshold",
        indicator: "RSI",
        params: { period: 14 },
        description: "RSI < 30",
        threshold: 30,
        comparator: "<",
      },
    ],
    exitConditions: [
      {
        type: "indicator_threshold",
        indicator: "RSI",
        description: "RSI > 65",
        threshold: 65,
        comparator: ">",
      },
    ],
  },
};
describe("saved builder workflow", () => {
  it("uses the persisted selection to compile even when the message only describes rules", async () => {
    const { selection, draft } = currentDraft(btc);
    const patch = await executablePatch(
      btc,
      updateDraft(draft, rules, selection),
      selection,
      rules,
    );
    expect(patch).toMatchObject({ timeframe: "15m", instrument: "BTC-PERP", language: "python" });
    expect(patch).toHaveProperty("pythonCode", expect.stringContaining("build_strategy"));
    expect(materiallyChanges({ ...btc, ...patch } as Strategy, patch!)).toBe(false);
  });
  it("saves full-equity sizing when the request supplies no order quantity", async () => {
    const { selection, draft } = currentDraft(btc);
    const patch = await executablePatch(btc, updateDraft(draft, rules, selection), selection, rules);
    expect(patch).toHaveProperty("nodes", expect.arrayContaining([
      expect.objectContaining({ type: "open_position", data: { side: "long", qtyType: "fullEquity" } }),
    ]));
    if (!patch || !("pythonCode" in patch) || typeof patch.pythonCode !== "string") throw Error("Missing generated source");
    const graph = pythonToGraph(patch.pythonCode)!;
    const bars = Array.from({ length: 22 }, (_, i) => {
      const price = 65_000 - i * 100;
      return { time: new Date(Date.UTC(2025, 0, 1, i)).toISOString(), open: price, high: price, low: price, close: price, volume: 1 };
    });
    const { actions } = await ruleSignals(graph, bars);
    const { trades } = runSignalBacktest(actions, bars, { ...DEFAULT_CONFIG, initialCapital: 10_000 });
    expect(trades).toHaveLength(1);
    expect(trades[0].qty * trades[0].entryPrice * (1 + DEFAULT_CONFIG.feeBps / 10_000)).toBeCloseTo(10_000, 6);
  });
  it("applies a full position sizing amendment without a literal source edit", async () => {
    const { selection, draft } = currentDraft(btc);
    const fixed = { ...rules, draftUpdate: { ...rules.draftUpdate, riskRules: { fixedQuantity: 0.05 } } };
    const saved = { ...btc, ...await executablePatch(btc, updateDraft(draft, fixed, selection), selection, fixed) } as Strategy;
    for (const change of [
      { positionSizing: { kind: "fullEquity" as const } },
      { draftUpdate: { riskRules: { positionSizePct: 100 } } },
    ]) {
      const reply: Reply = { action: "build", message: "全仓", ...change };
      const patch = await executablePatch(saved, updateDraft(currentDraft(saved).draft, reply, selection), selection, reply, true);
      expect(patch).toHaveProperty("edges", saved.edges);
      expect(patch).toHaveProperty("nodes", expect.arrayContaining([
        expect.objectContaining({ type: "open_position", data: expect.objectContaining({ qtyType: "fullEquity" }) }),
      ]));
    }
  });
  it("retains fractional fixed units through draft compilation and canvas import", async () => {
    const { selection, draft } = currentDraft(btc);
    const sized = { ...rules, draftUpdate: { ...rules.draftUpdate, riskRules: { fixedQuantity: 0.05 } } };
    const patch = await executablePatch(btc, updateDraft(draft, sized, selection), selection, sized);
    expect(patch).toHaveProperty("nodes", expect.arrayContaining([
      expect.objectContaining({ type: "open_position", data: expect.objectContaining({ qty: 0.05 }) }),
    ]));
    expect(currentDraft({ ...btc, ...patch } as Strategy).draft.riskRules?.fixedQuantity).toBe(0.05);
  });
  it("requires quoted evidence for execution changes and rejects a mismatched timeframe", () => {
    const base = savedSelection({ ...btc, timeframe: "1h" });
    expect(resolveSelection(base, undefined, "use a 15m filter").timeframe).toBe("1h");
    expect(
      resolveSelection(base, { timeframe: "15m", evidence: "15 minutes" }, "Trade on 15 minutes")
        .timeframe,
    ).toBe("15m");
    expect(() =>
      resolveSelection(base, { timeframe: "1h", evidence: "15 minutes" }, "Trade on 15 minutes"),
    ).toThrow();
    expect(() =>
      resolveSelection(base, { instrument: "UNKNOWN", evidence: "UNKNOWN" }, "trade UNKNOWN"),
    ).toThrow();
  });
  it("honors direct execution instructions even if the AI omits a settings delta", () => {
    const base = savedSelection({ ...btc, timeframe: "1h" });
    expect(resolveSelection(base, {}, "Trade on 15 mins").timeframe).toBe("15m");
    expect(resolveSelection(base, {}, "Trade on 15m or 30m?").timeframe).toBe("1h");
    expect(() =>
      resolveSelection(base, { evidence: "15m", timeframe: "15m" }, "Add a 15m trend filter"),
    ).toThrow();
    expect(matchesInstrument("BTCUSDT", "BTC-PERP")).toBe(true);
    expect(matchesInstrument("ETHUSDT", "BTC-PERP")).toBe(false);
  });
  it("preserves pending choices across turns until another editor changes the saved version", () => {
    const selection = { ...savedSelection(btc), timeframe: "30m" };
    const previous = { selection, revision: btc.updatedAt.toISOString() };
    expect(currentDraft(btc, previous).draft.timeframe).toBe("30m");
    expect(
      currentDraft({ ...btc, updatedAt: new Date(+btc.updatedAt + 1) }, previous).draft.timeframe,
    ).toBe("15m");
  });
  it("keeps existing source on a settings-only change and leaves explanations alone", async () => {
    const s = { ...btc, language: "python", pythonCode: "def generate_signals(bars): return []" };
    const { selection, draft } = currentDraft(s);
    const changed = { ...selection, instrument: "ETH-PERP" };
    expect(
      await executablePatch(s, draft, changed, { action: "build", message: "switch" }),
    ).toEqual({ timeframe: "15m", instrument: "ETH-PERP" });
    expect(await executablePatch(s, draft, selection, { ...rules, action: "answer" })).toBeNull();
  });
  it("rejects a partial implementation rather than trading the long half of a two-sided request", async () => {
    const { selection, draft } = currentDraft(btc);
    await expect(
      executablePatch(
        btc,
        { ...updateDraft(draft, rules, selection), direction: "both" },
        selection,
        rules,
      ),
    ).rejects.toThrow(/long side only/);
  });
  it("compiles portfolio rankings against the saved market list and execution timeframe", async () => {
    const s = {
      ...btc,
      language: "cross_market",
      crossMarketKind: "equal-weight",
      universe: {
        exchange: "binance",
        timeframe: "15m",
        symbols: ["BTC/USDT:USDT", "ETH/USDT:USDT"],
      },
    };
    const { selection, draft } = currentDraft(s);
    const patch = await executablePatch(s, draft, selection, {
      action: "build",
      message: "Rank",
      portfolioDraft: DEFAULT_CUSTOM_PORTFOLIO,
    });
    expect(patch).toMatchObject({
      crossMarketKind: "python-portfolio",
      timeframe: "15m",
      universe: { symbols: s.universe.symbols, timeframe: "15m" },
      params: { code: expect.stringContaining("build_portfolio") },
    });
  });
});

describe("revising saved implementations", () => {
  it("edits a Python-only strategy with empty history and preserves the rest verbatim", async () => {
    const code =
      "# keep my sizing\ndef generate_signals(bars):\n    limit = 94000\n    return [None if b['close'] < limit else {'action':'long','qty':0.2} for b in bars]\n";
    const s = { ...btc, language: "python", pythonCode: code };
    const { draft, selection } = currentDraft(s);
    expect(draft.entryConditions).toHaveLength(0);
    const patch = await executablePatch(
      s,
      draft,
      selection,
      {
        message: "updated",
        action: "build",
        sourceEdits: [{ before: "limit = 94000", after: "limit = 95000" }],
      },
      true,
    );
    expect(patch).toMatchObject({
      pythonCode: code.replace("94000", "95000"),
      language: "python",
      nodes: [],
    });
    await expect(executablePatch(s, draft, selection, rules, true)).rejects.toThrow(/passage/);
  });
  it("refuses ambiguous or invalid code edits", async () => {
    const s = {
      ...btc,
      language: "python",
      pythonCode:
        "def generate_signals(bars):\n    return [None if 1 == 1 else None for b in bars]",
    };
    const { draft, selection } = currentDraft(s);
    for (const before of ["None", "missing", "def generate_signals(bars):"]) {
      await expect(
        executablePatch(
          s,
          draft,
          selection,
          { message: "edit", action: "build", sourceEdits: [{ before, after: "?" }] },
          true,
        ),
      ).rejects.toThrow();
    }
  });
});
