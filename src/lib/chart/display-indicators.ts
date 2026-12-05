/**
 * Display-only chart indicators: shown on the market chart for reading the
 * market, never part of a strategy's logic. They are computed in the browser
 * from the candles on screen with the same step functions the strategy engine
 * uses, so an SMA(20) here matches an SMA(20) node in a strategy.
 *
 * The chosen set (and the chart type) is a per-browser preference shared by
 * every strategy; see useChartPrefs.
 */
import { indicatorRegistry } from "@/lib/indicators/registry";
import { colorFor, paneFor, seriesTypeFor } from "@/lib/indicators/display";
import type { IndicatorDefinition, IndicatorParameterSchema } from "@/lib/indicators/types";

export type DisplayIndicator = {
  /** Unique per added instance, so two SMAs can coexist. */
  key: string;
  /** "volume" or an indicator registry id. */
  id: string;
  params: Record<string, number | string>;
};

export type CatalogEntry = {
  id: string;
  name: string;
  description: string;
  category: IndicatorDefinition["category"];
  pane: "overlay" | "separate";
  parameters: IndicatorParameterSchema[];
};

export const VOLUME_ID = "volume";
const UP = "rgba(25,150,112,0.55)";
const DOWN = "rgba(215,92,117,0.55)";

const VOLUME_ENTRY: CatalogEntry = {
  id: VOLUME_ID,
  name: "Volume",
  description: "Traded volume per candle, green when the candle closed up and red when it closed down, with its moving average.",
  category: "volume",
  pane: "separate",
  parameters: [{ name: "ma", type: "integer", label: "MA length", default: 20, min: 0, max: 500 }],
};

export function displayCatalog(): CatalogEntry[] {
  return [
    VOLUME_ENTRY,
    ...indicatorRegistry.getAll().map((d) => ({
      id: d.id, name: d.name, description: d.description, category: d.category, pane: paneFor(d), parameters: d.parameters,
    })),
  ];
}

export function catalogEntry(id: string): CatalogEntry | undefined {
  return id === VOLUME_ID ? VOLUME_ENTRY : displayCatalog().find((e) => e.id === id);
}

export function defaultParams(entry: CatalogEntry): Record<string, number | string> {
  return Object.fromEntries(entry.parameters.map((p) => [p.name, p.default]));
}

/** "SMA (period 20)" — same shape as the strategy indicator names. */
export function displayName(ind: DisplayIndicator): string {
  const entry = catalogEntry(ind.id);
  if (!entry) return ind.id;
  const shown = entry.parameters.filter((p) => p.type !== "select" || ind.params[p.name] !== p.default);
  if (!shown.length) return entry.name;
  return `${entry.name} (${shown.map((p) => `${p.name} ${ind.params[p.name] ?? p.default}`).join(", ")})`;
}

/** Clamp and fill params from the schema; unknown keys are dropped. */
export function normalizeParams(entry: CatalogEntry, params: Record<string, unknown>): Record<string, number | string> {
  const out: Record<string, number | string> = {};
  for (const p of entry.parameters) {
    const raw = params[p.name];
    if (p.type === "select") {
      out[p.name] = typeof raw === "string" && p.options?.includes(raw) ? raw : p.default;
      continue;
    }
    let n = Number(raw);
    if (!Number.isFinite(n)) n = Number(p.default);
    if (p.type === "integer") n = Math.round(n);
    if (p.min != null) n = Math.max(p.min, n);
    if (p.max != null) n = Math.min(p.max, n);
    out[p.name] = n;
  }
  return out;
}

export type DisplayPoint = { time: number; value: number; color?: string };
export type DisplaySeries = { seriesId: string; label: string; type: "line" | "histogram"; color: string; data: DisplayPoint[] };
export type DisplayResult = {
  key: string;
  name: string;
  pane: "overlay" | "separate";
  series: DisplaySeries[];
};

type Bar = { time: number; open: number; high: number; low: number; close: number; volume?: number };

/** Series layout of an indicator, without data (stable across new candles). */
export function displayLayout(ind: DisplayIndicator): DisplayResult | null {
  if (ind.id === VOLUME_ID) {
    const ma = Number(ind.params.ma ?? 20);
    return {
      key: ind.key, name: displayName(ind), pane: "separate",
      series: [
        { seriesId: `d:${ind.key}:volume`, label: "Volume", type: "histogram", color: UP, data: [] },
        ...(ma > 0 ? [{ seriesId: `d:${ind.key}:ma`, label: `MA ${ma}`, type: "line" as const, color: "#c26a12", data: [] }] : []),
      ],
    };
  }
  const def = indicatorRegistry.get(ind.id);
  if (!def) return null;
  return {
    key: ind.key, name: displayName(ind), pane: paneFor(def),
    series: def.outputs.filter((f) => f.type === "number").map((f) => ({
      seriesId: `d:${ind.key}:${f.name}`,
      label: f.label,
      type: seriesTypeFor(def, f),
      color: colorFor(def, f, def.outputs.indexOf(f)),
      data: [],
    })),
  };
}

/** Compute an indicator over bars (ascending time). */
export function computeDisplay(ind: DisplayIndicator, bars: Bar[]): DisplayResult | null {
  const layout = displayLayout(ind);
  if (!layout) return null;
  if (ind.id === VOLUME_ID) {
    const [vol, maSeries] = layout.series;
    const period = Number(ind.params.ma ?? 20);
    let sum = 0;
    for (let i = 0; i < bars.length; i++) {
      const b = bars[i];
      if (b.volume == null) continue;
      vol.data.push({ time: b.time, value: b.volume, color: b.close >= b.open ? UP : DOWN });
      if (!maSeries) continue;
      sum += b.volume;
      const n = vol.data.length;
      if (n > period) sum -= vol.data[n - 1 - period].value;
      if (n >= period) maSeries.data.push({ time: b.time, value: sum / period });
    }
    return layout;
  }
  const def = indicatorRegistry.get(ind.id)!;
  const params = { ...Object.fromEntries(def.parameters.map((p) => [p.name, p.default])), ...ind.params };
  let state = def.createState(params);
  const byName = new Map(layout.series.map((s) => [s.seriesId.slice(`d:${ind.key}:`.length), s]));
  for (const b of bars) {
    const { outputs, nextState } = def.step({ bar: { ...b, timeSec: b.time }, params, state });
    state = nextState;
    for (const [name, s] of byName) {
      const v = outputs[name];
      if (v != null && Number.isFinite(v)) s.data.push({ time: b.time, value: v });
    }
  }
  return layout;
}

// ── Preferences (per browser, shared by all strategies) ─────────────────────

export const CHART_TYPES = ["candles", "hollow", "bars", "line", "area", "baseline", "heikinAshi"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export type ChartPrefs = {
  indicators: DisplayIndicator[];
  chartType: ChartType;
  /** Stop/target segments for every trade (the selected trade always shows them). */
  tradeLevels: boolean;
};

export const DEFAULT_PREFS: ChartPrefs = {
  indicators: [{ key: "volume", id: VOLUME_ID, params: { ma: 20 } }],
  chartType: "candles",
  tradeLevels: true,
};

export function parsePrefs(raw: string | null): ChartPrefs {
  if (!raw) return DEFAULT_PREFS;
  try {
    const p = JSON.parse(raw) as Partial<ChartPrefs>;
    const indicators = Array.isArray(p.indicators)
      ? p.indicators.flatMap((i) => {
          const entry = i && typeof i.id === "string" ? catalogEntry(i.id) : undefined;
          return entry && typeof i.key === "string" ? [{ key: i.key, id: i.id, params: normalizeParams(entry, i.params ?? {}) }] : [];
        })
      : DEFAULT_PREFS.indicators;
    return {
      indicators,
      chartType: CHART_TYPES.includes(p.chartType as ChartType) ? (p.chartType as ChartType) : DEFAULT_PREFS.chartType,
      tradeLevels: typeof p.tradeLevels === "boolean" ? p.tradeLevels : DEFAULT_PREFS.tradeLevels,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

/** Heikin Ashi candles from regular candles (ascending time). */
export function heikinAshi<T extends Bar>(bars: T[]): T[] {
  const out: T[] = [];
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const close = (b.open + b.high + b.low + b.close) / 4;
    const prev = out[i - 1];
    const open = prev ? (prev.open + prev.close) / 2 : (b.open + b.close) / 2;
    out.push({ ...b, open, close, high: Math.max(b.high, open, close), low: Math.min(b.low, open, close) });
  }
  return out;
}
