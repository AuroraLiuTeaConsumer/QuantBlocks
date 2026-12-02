/**
 * Pure helpers for resolving indicator display metadata (pane placement,
 * series type, color). These are client-safe — no DB or engine imports.
 */

import type { IndicatorDefinition, IndicatorOutputField } from "./types";

export type IndicatorPane = "overlay" | "separate";
export type PaneSeriesType = "line" | "histogram";

/** Fixed palette for deterministic per-field coloring. */
const PALETTE = [
  "#22a293",
  "#5b8def",
  "#c26a12",
  "#8e6bd6",
  "#d75c75",
  "#199670",
  "#2f3837",
  "#c2a633",
] as const;

/**
 * Overlay indicators plot on the price candles; everything else gets its own
 * pane. Defaults to "separate" when `display.pane` is absent.
 */
export function paneFor(def: IndicatorDefinition): IndicatorPane {
  return def.display?.pane ?? "separate";
}

/**
 * "histogram" for a field literally named "histogram" or overridden via
 * `display.fields`; otherwise "line".
 */
export function seriesTypeFor(
  def: IndicatorDefinition,
  field: IndicatorOutputField,
): PaneSeriesType {
  const override = def.display?.fields?.[field.name]?.seriesType;
  if (override) return override;
  return field.name === "histogram" ? "histogram" : "line";
}

/**
 * Deterministic color per (indicatorId, fieldName). `fieldIndex` is the field's
 * position in `IndicatorDefinition.outputs`. Colors are stable across reloads.
 * `display.fields[field.name].color` overrides when present.
 */
export function colorFor(
  def: IndicatorDefinition,
  field: IndicatorOutputField,
  fieldIndex: number,
): string {
  const override = def.display?.fields?.[field.name]?.color;
  if (override) return override;
  return PALETTE[fieldIndex % PALETTE.length];
}
