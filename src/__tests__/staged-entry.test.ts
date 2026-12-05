import { afterEach, expect, it, vi } from "vitest";
import { stagedEntryGraph } from "../lib/ai/staged-entry";
import { graphToPython, pythonToGraph } from "../lib/strategy/python-source";
import { ruleSignals } from "../lib/python/rule-signals";
import { validateGraph } from "../lib/strategy/validator";
import { DEFAULT_CONFIG, runSignalBacktest } from "../lib/backtest/backtest";
import { createInitialState, stepSignals } from "../lib/strategy/engine";

afterEach(() => vi.unstubAllEnvs());
for (const side of ["long", "short"] as const) {
  it(`executes both price targets for a ${side} from Python and preserves fills after resume`, async () => {
    vi.stubEnv("QUANTBLOCKS_ENABLE_PYTHON", "1");
    const dir = side === "long" ? 1 : -1;
    const leg = { signal: "go", stop: "stop", first: "t1", final: "t2" };
    const graph = stagedEntryGraph(
      {
        indicator: "levels",
        [side]: leg,
        firstFraction: 0.5,
        moveToBreakeven: true,
        sizing: { kind: "riskCash", value: 20 },
      },
      [
        {
          id: "levels",
          name: "Levels",
          pane: "overlay",
          params: {},
          outputs: ["go", "stop", "t1", "t2"],
          code: `def update(bar,state,params):\n    return {"go":int(not state),"stop":${100 - 5 * dir},"t1":${100 + 5 * dir},"t2":${100 + 10 * dir}}, {"ready":1}`,
        },
      ],
    );
    expect(validateGraph(graph).valid).toBe(true);
    const restored = pythonToGraph(graphToPython(graph))!;
    expect(restored).toEqual(graph);
    const candles = [
      [100, 101, 99, 100],
      [100, 102, 99, 101],
      [103, 106, 102, 105],
      [106, 111, 104, 109],
    ].map(([o, h, l, c], i) => {
      const mirror = (v: number) => 100 + (v - 100) * dir;
      return {
        time: new Date(Date.UTC(2026, 0, 1, i)).toISOString(),
        open: mirror(o),
        high: Math.max(mirror(h), mirror(l)),
        low: Math.min(mirror(h), mirror(l)),
        close: mirror(c),
        volume: 20,
      };
    });
    const { actions } = await ruleSignals(restored, candles, 3600000);
    const trades = runSignalBacktest(actions, candles, {
      ...DEFAULT_CONFIG,
      slippageBps: 0,
      feeBps: 0,
    }).trades;
    // One position, two target fills: one trade at the average exit.
    expect(trades.map((t) => [t.side, t.qty, t.exitPrice, t.pnl])).toEqual([[side, 4, 100 + 7.5 * dir, 30]]);
    const fills = trades[0].details?.fills ?? [];
    expect(fills.map((f) => [f.qty, f.price, f.pnl])).toEqual([
      [2, 100 + 5 * dir, 10],
      [2, 100 + 10 * dir, 20],
    ]);
    const exits: number[] = [];
    let state = createInitialState(10000);
    for (const [i, b] of candles.entries()) {
      const r = stepSignals(
        { ...b, timeSec: Date.parse(b.time) / 1000 },
        JSON.parse(JSON.stringify(state)),
        actions[i],
      );
      state = r.state;
      exits.push(...r.events.flatMap((e) => (e.kind === "CLOSED" ? [e.exitPrice] : [])));
      if (i === 2) expect([state.position?.slPrice, state.position?.qty]).toEqual([100, 2]);
    }
    expect(exits).toEqual(fills.map((f) => f.price));
    const fill = actions[0][0];
    const bar = { timeSec: 0, open: 100, high: 100, low: 100, close: 100 };
    const pending = stepSignals(bar, createInitialState(10000), [fill]).state;
    const invalid = 100 + 6 * dir;
    expect(
      stepSignals(
        { ...bar, open: invalid, close: invalid, high: invalid, low: invalid },
        pending,
        [],
      ).events,
    ).toEqual([]);
    const flat = stepSignals({ ...bar, high: 106, low: 94 }, pending, []);
    expect(flat.events.map((e) => (e.kind === "CLOSED" ? [e.reason, e.qty] : e.kind))).toEqual([
      "OPENED",
      ["stopLoss", 4],
    ]);
    const entry = stepSignals(bar, pending, []).state;
    const breakeven = stepSignals(
      { ...bar, high: side === "long" ? 106 : 101, low: side === "long" ? 99 : 94 },
      entry,
      [],
    );
    expect(
      breakeven.events.map((e) => (e.kind === "CLOSED" ? [e.exitPrice, e.qty] : null)),
    ).toEqual([
      [100 + 5 * dir, 2],
      [100, 2],
    ]);
  });
}
