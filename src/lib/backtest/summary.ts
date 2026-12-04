/**
 * Small, list-ready digest of a completed backtest run.
 *
 * A run's `log` holds the full equity curve, debug events and split detail and
 * can reach several MB. Lists (strategies, portfolio) only need a sparkline and
 * the in-sample / out-of-sample verdict, so that digest is written next to the
 * log when the run completes and lists read it instead of the log.
 */

import { splitFromEquity, verdictFor, type SplitLike } from "./overfit";
import type { EnrichedStrategy } from "@/lib/portfolio/types";

export const SUMMARY_VERSION = 1;

/** Points kept for list sparklines. */
const SPARK_POINTS = 24;

export type BacktestSummary = {
  v: typeof SUMMARY_VERSION;
  spark: number[];
  oos: EnrichedStrategy["oos"];
};

/** Downsample to at most `max` evenly spaced points, keeping first and last. */
export function downsampleSpark(arr: number[], max = SPARK_POINTS): number[] {
  if (arr.length <= max) return arr;
  const step = (arr.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => arr[Math.round(i * step)]);
}

type LogShape = {
  split?: SplitLike | null;
  splitUnavailable?: string | null;
  equityCurve?: Array<{ time: string; equity: number }>;
  crossMarket?: { rebalances?: Array<{ time: string }> };
};

/** In-sample vs out-of-sample verdict for a run log (see overfit.ts). */
export function oosFromLog(rawLog: unknown): EnrichedStrategy["oos"] {
  const log = (rawLog ?? {}) as LogShape;
  let split: SplitLike | null = log.split ?? null;
  if (!split && log.crossMarket && Array.isArray(log.equityCurve)) {
    split = splitFromEquity(log.equityCurve, 0.7, (log.crossMarket.rebalances ?? []).map((r) => r.time));
  }
  const v = verdictFor(split, log.splitUnavailable);
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : null);
  return {
    isSharpe: num(split?.train.metrics?.sharpe),
    oosSharpe: num(split?.test.metrics?.sharpe),
    level: v.level,
    stat: v.stat,
  };
}

export function summarizeBacktestLog(rawLog: unknown): BacktestSummary {
  const log = (rawLog ?? {}) as LogShape;
  const curve = Array.isArray(log.equityCurve) ? log.equityCurve : [];
  return {
    v: SUMMARY_VERSION,
    spark: downsampleSpark(curve.map((p) => p.equity)),
    oos: oosFromLog(log),
  };
}

/** A stored summary written by this version, or null if absent or stale. */
export function readSummary(raw: unknown): BacktestSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Partial<BacktestSummary>;
  return s.v === SUMMARY_VERSION && Array.isArray(s.spark) ? (s as BacktestSummary) : null;
}
