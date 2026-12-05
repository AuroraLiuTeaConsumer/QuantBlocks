import { prepareCustomGraph } from "@/lib/indicators/prepare-graph";
import { indicatorDefinition } from "@/lib/indicators/custom-node";
import type { IndicatorDefinition } from "@/lib/indicators/types";
import { customSeries } from "@/lib/indicators/custom-series";
import { TIMEFRAME_MS } from "@/lib/market-data/types";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { resolveStrategyBars } from "@/lib/market-data/strategy-bars";
import { indicatorRegistry } from "@/lib/indicators/registry";
import { paneFor, seriesTypeFor, colorFor } from "@/lib/indicators/display";
import { compileGraph, createInitialState, step } from "@/lib/strategy/engine";
import type { Bar } from "@/lib/strategy/engine";
import type { StrategyGraph } from "@/lib/strategy/graphTypes";

// ── Response types ────────────────────────────────────────────────────────────

export interface IndicatorFieldSeries {
  seriesId: string;             // `${nodeId}:${fieldName}`
  fieldName: string;
  label: string;
  seriesType: "line" | "histogram";
  color: string;
  values: (number | null)[];    // parallel to `times`
}

export interface IndicatorSeriesGroup {
  nodeId: string;
  indicatorId: string;
  name: string;                 // e.g. "RSI (14)"
  category: string;
  pane: "overlay" | "separate";
  fields: IndicatorFieldSeries[];
  /** Parameters the series were computed with (graph indicator nodes). */
  params?: Record<string, number | string>;
}

export interface IndicatorsResponse {
  timeframe: string;
  times: number[];              // UTC seconds ascending — parallel to bar times
  indicators: IndicatorSeriesGroup[];
  source: string;
}

// ── Constants ─────────────────────────────────────────────────────────────────

const DEFAULT_TIMEFRAME = "1h";
const DEFAULT_LIMIT = 500;
const MAX_LIMIT = 2_000;

// ── Route ─────────────────────────────────────────────────────────────────────

/**
 * GET /api/strategies/:id/indicators
 *
 * Returns time-series values for every indicator node in the strategy graph,
 * computed over the same bar window as the bars route. The `times` array is
 * parallel to each `field.values` array. Null values represent warmup periods.
 *
 * Query params mirror the bars route exactly:
 *   timeframe, limit, start, end, resample
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  const strategy = await prisma.strategy.findFirst({ where: { id, deletedAt: null } });
  if (!strategy) {
    return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
  }

  const { searchParams } = new URL(req.url);
  const timeframe =
    searchParams.get("timeframe") ?? strategy.timeframe ?? DEFAULT_TIMEFRAME;
  const limitRaw = searchParams.get("limit");
  const limit = Math.min(
    Math.max(1, limitRaw ? parseInt(limitRaw, 10) : DEFAULT_LIMIT),
    MAX_LIMIT,
  );

  if (Number.isNaN(limit)) {
    return NextResponse.json({ error: "Invalid limit parameter" }, { status: 400 });
  }

  // ── Resolve bars (same logic as bars route) ───────────────────────────────

  const { bars: rawBars, source } = await resolveStrategyBars(strategy, {
    timeframe,
    limit,
    start: searchParams.get("start"),
    end: searchParams.get("end"),
    resample: searchParams.get("resample") === "true",
  });

  // Sort ascending by time — required for engine step order.
  const bars = [...rawBars].sort((a, b) => a.time - b.time);
  const times = bars.map((b) => b.time);

  if (bars.length === 0) {
    return NextResponse.json({
      timeframe,
      times: [],
      indicators: [],
      source,
    } satisfies IndicatorsResponse);
  }

  let customGroups: IndicatorSeriesGroup[];
  try { customGroups = await customSeries(strategy.customIndicators, bars, TIMEFRAME_MS[timeframe as keyof typeof TIMEFRAME_MS]); }
  catch (e) { return NextResponse.json({error:e instanceof Error ? e.message : "Custom indicator failed"},{status:422}); }

  // ── Compile the strategy graph ────────────────────────────────────────────

  const graph: StrategyGraph = {
    nodes: strategy.nodes as StrategyGraph["nodes"],
    edges: strategy.edges as StrategyGraph["edges"],
  };

  const compiled = compileGraph(graph);
  if (!compiled.ok) {
    return NextResponse.json(
      { error: "Strategy graph failed to compile", details: compiled.errors },
      { status: 422 },
    );
  }

  // ── Collect indicator node descriptors ────────────────────────────────────

  type IndicatorDescriptor = {
    definition: IndicatorDefinition;
    nodeId: string;
    indicatorId: string;
    params: Record<string, number | string>;
    isLegacyRsi: boolean; // true → reads nodeValues[nodeId] directly
    /** The node's own display name (renamed in the Indicators panel), if any. */
    label?: string;
  };

  const descriptors: IndicatorDescriptor[] = [];

  for (const node of graph.nodes) {
    if (node.type === "indicator") {
      const { indicatorId, params } = node.data;
      const def = indicatorDefinition(node.data);
      if (!def) {
        console.warn(`[indicators] Unknown indicatorId "${indicatorId}" on node ${node.id}`);
        continue;
      }
      descriptors.push({
        definition: def,
        nodeId: node.id,
        indicatorId,
        params: params ?? {},
        isLegacyRsi: false,
        label: node.data.indicatorName?.trim() || undefined,
      });
    } else if (node.type === "rsi") {
      const def = indicatorRegistry.get("rsi");
      if (!def) {
        console.warn(`[indicators] RSI indicator not found in registry`);
        continue;
      }
      descriptors.push({
        definition: def,
        nodeId: node.id,
        indicatorId: "rsi",
        params: { period: (node.data as { period?: number }).period ?? 14 },
        isLegacyRsi: true,
      });
    }
  }

  if (descriptors.length === 0) {
    return NextResponse.json({
      timeframe,
      times,
      indicators: customGroups,
      source,
    } satisfies IndicatorsResponse);
  }

  // ── Step loop: run every bar through the engine ───────────────────────────

  // Accumulate per-indicator, per-field value arrays indexed by bar position.
  // Map: nodeId → fieldName → number[]
  const valueBuffers = new Map<string, Map<string, (number | null)[]>>();
  for (const d of descriptors) {
    const def = d.definition;
    const fieldMap = new Map<string, (number | null)[]>();
    if (d.isLegacyRsi) {
      fieldMap.set("value", []);
    } else {
      for (const f of def.outputs) {
        fieldMap.set(f.name, []);
      }
    }
    valueBuffers.set(d.nodeId, fieldMap);
  }

  try { compiled.value.customIndicators = await prepareCustomGraph(graph, bars.map(b=>({...b,time:new Date(b.time*1000).toISOString(),volume:b.volume ?? 0})), {}, TIMEFRAME_MS[timeframe as keyof typeof TIMEFRAME_MS]); }
  catch (e) { return NextResponse.json({error:e instanceof Error ? e.message : "Custom indicator failed"},{status:422}); }

  let engineState = createInitialState(10_000);

  for (const barItem of bars) {
    const bar: Bar = {
      timeSec: barItem.time,
      open: barItem.open,
      high: barItem.high,
      low: barItem.low,
      close: barItem.close,
      volume: barItem.volume ?? 0,
    };

    const result = step(compiled.value, bar, engineState);
    engineState = result.state;

    for (const d of descriptors) {
      const fieldMap = valueBuffers.get(d.nodeId)!;
      if (d.isLegacyRsi) {
        // Legacy rsi node: value stored directly at nodeId (no field suffix)
        const raw = engineState.nodeValues[d.nodeId];
        const v: number | null = typeof raw === "number" ? raw : null;
        fieldMap.get("value")!.push(v);
      } else {
        const def = d.definition;
        for (const f of def.outputs) {
          const raw = engineState.nodeValues[`${d.nodeId}:${f.name}`];
          const v: number | null = typeof raw === "number" ? raw : null;
          fieldMap.get(f.name)!.push(v);
        }
      }
    }
  }

  // ── Build response groups ─────────────────────────────────────────────────

  const indicatorGroups: IndicatorSeriesGroup[] = [];

  for (const d of descriptors) {
    const def = d.definition;
    const fieldMap = valueBuffers.get(d.nodeId)!;

    // Build a human-readable name: "RSI (14)" or "SMA (20,close)"
    // Name every parameter so panes read unambiguously, e.g.
    // "RSI (period 14)" or "MACD (fast 12, slow 26, signal 9)".
    const paramEntries = Object.entries(d.params).filter(([, v]) => v != null && v !== "");
    const base = d.label ?? def.name;
    const name =
      paramEntries.length > 0
        ? `${base} (${paramEntries.map(([k, v]) => `${k} ${v}`).join(", ")})`
        : base;

    const fields: IndicatorFieldSeries[] = [];

    const outputFields = d.isLegacyRsi
      ? [{ name: "value", label: def.outputs[0]?.label ?? "Value", type: "number" as const }]
      : def.outputs;

    outputFields.forEach((f, fieldIndex) => {
      fields.push({
        seriesId: `${d.nodeId}:${f.name}`,
        fieldName: f.name,
        label: f.label,
        seriesType: seriesTypeFor(def, f),
        color: colorFor(def, f, fieldIndex),
        values: fieldMap.get(f.name)!,
      });
    });

    indicatorGroups.push({
      nodeId: d.nodeId,
      indicatorId: d.indicatorId,
      name,
      category: def.category,
      pane: paneFor(def),
      fields,
      params: d.params,
    });
  }

  return NextResponse.json({
    timeframe,
    times,
    indicators: [...indicatorGroups, ...customGroups],
    source,
  } satisfies IndicatorsResponse);
}
