import path from "node:path";
import {
  compileGraph,
  createInitialState,
  type Action,
  type EngineState,
} from "../strategy/engine";
import type { StrategyGraph } from "../strategy/graphTypes";
import type { Candle } from "../backtest/backtest";
import { prepareCustomGraph } from "../indicators/prepare-graph";
import { indicatorRegistry } from "../indicators/registry";
import { createRsiState, stepRsi } from "../strategy/engine/indicators/rsi";
import { execRunner } from "./run-strategy";

export async function ruleSignals(
  graph: StrategyGraph,
  bars: Candle[],
  timeframeMs?: number,
  state: EngineState = createInitialState(),
  previousMs?: number,
) {
  // Keep Python inputs bounded. Only the last indicator state crosses each batch boundary.
  const batchSize = 1024;
  if (bars.length > batchSize && graph.nodes.some(n => n.type === "indicator" && n.data.customDefinition)) {
    const actions: Action[][] = [], rows: Record<string, number | null>[] = [];
    let cursor = state, prev = previousMs;
    for (let i = 0; i < bars.length; i += batchSize) {
      const slice = bars.slice(i, i + batchSize);
      const part = await evaluateBatch(graph, slice, timeframeMs, cursor, prev);
      actions.push(...part.actions);
      rows.push(...part.rows);
      cursor = { ...cursor, indicators: part.indicators, nodeValues: part.last, prevBooleans: {}, prevSeries: {} };
      prev = Date.parse(slice[slice.length - 1].time);
    }
    return { actions, rows, indicators: cursor.indicators, last: cursor.nodeValues };
  }
  return evaluateBatch(graph, bars, timeframeMs, state, previousMs);
}

async function evaluateBatch(
  graph: StrategyGraph, bars: Candle[], timeframeMs: number | undefined, state: EngineState, previousMs?: number,
) {
  const compiled = compileGraph(graph);
  if (!compiled.ok) throw new Error(compiled.errors.map((e) => e.message).join("; "));
  const indicators = structuredClone(state.indicators);
  const custom = await prepareCustomGraph(graph, bars, indicators.generic, timeframeMs, previousMs, true);
  for (const [id, snapshots] of Object.entries(custom.states)) {
    indicators.generic[id] = snapshots[Date.parse(bars[bars.length - 1].time) / 1000];
  }
  const nodes = graph.nodes.filter((n) => n.type === "rsi" || n.type === "indicator");
  const rows = bars.map((b) => {
    const values: Record<string, number | null> = {};
    const bar = { ...b, volume: b.volume ?? 0, timeSec: Date.parse(b.time) / 1000 };
    for (const node of nodes) {
      if (node.type === "rsi") {
        const r = stepRsi(
          indicators.rsi[node.id] ?? createRsiState(node.data.period ?? 14),
          b.close,
        );
        indicators.rsi[node.id] = r.nextState;
        values[node.id] = r.value;
      } else if (node.type === "indicator") {
        const data = node.data;
        if (data.customDefinition) {
          const fields = custom.values[node.id][bar.timeSec];
          for (const [field, v] of Object.entries(fields)) values[node.id + ":" + field] = v;
          values[node.id] = fields[data.customDefinition.outputs[0]] ?? null;
        } else {
          const def = indicatorRegistry.get(data.indicatorId);
          if (!def) throw new Error("Unknown indicator: " + data.indicatorId);
          const params = data.params ?? {};
          const result = def.step({
            bar,
            params,
            state: (indicators.generic[node.id] ?? def.createState(params)) as ReturnType<
              typeof def.createState
            >,
          });
          indicators.generic[node.id] = result.nextState;
          for (const [field, v] of Object.entries(result.outputs))
            values[node.id + ":" + field] = v;
          values[node.id] = result.outputs[def.outputs[0]?.name] ?? null;
        }
      }
    }
    return values;
  });
  const raw = await execRunner(
    JSON.stringify({
      program: compiled.value,
      bars,
      indicators: rows,
      previous: { ...state.nodeValues, ...state.prevSeries, ...state.prevBooleans },
    }),
    30000,
    path.join(process.cwd(), "scripts/rule_signals.py"),
  );
  const result = JSON.parse(raw) as { actions: Action[][]; last: EngineState["nodeValues"] };
  if (result.actions.length !== bars.length)
    throw new Error("Python signals do not align with bars");
  return { ...result, indicators, rows };
}
