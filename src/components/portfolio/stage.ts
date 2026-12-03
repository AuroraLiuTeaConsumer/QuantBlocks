import type { EnrichedStrategy } from "@/lib/portfolio/types";
import { VERDICT_STYLE } from "@/lib/backtest/overfit";

export type Stage = "Draft" | "Backtested" | "Paper" | "Live";

/**
 * The single stage vocabulary used across the app: Draft → Backtested → Paper
 * → Live. A running paper session is "Paper" (not "Launched"): no strategy
 * trades live capital yet, so nothing is ever shown as Live.
 */
export function stageOf(s: EnrichedStrategy): Stage {
  if (s.status === "launched") return "Paper";
  if (s.status === "testing") return "Backtested";
  return "Draft";
}

export const STAGE_STYLE: Record<Stage, { bg: string; fg: string }> = {
  Draft: { bg: "var(--surface-2)", fg: "var(--text-3)" },
  Backtested: { bg: "#eef1f1", fg: "var(--text-2)" },
  Paper: { bg: "var(--sage-bg)", fg: "var(--sage-ink)" },
  Live: { bg: "var(--accent)", fg: "var(--text-1)" },
};

export function scopeOf(s: EnrichedStrategy): "Single market" | "Portfolio" {
  return s.language === "cross_market" ? "Portfolio" : "Single market";
}

/** Short label for the markets a strategy trades, e.g. "BTC-PERP · 30m". */
export function marketsOf(s: EnrichedStrategy, tr: (text: string, values?: Record<string, string | number>) => string): string {
  if (s.language !== "cross_market") return `${s.instrument} · ${s.timeframe}`;
  const label = s.universeLabel ?? "";
  const m = label.match(/(\d+) symbols?/);
  const markets = m ? tr("{n} markets", { n: m[1] }) : tr(label.includes("all stored") ? "All stored" : "Portfolio");
  return `${markets} · ${s.timeframe}`;
}

/** Headline return: live paper ROI when running, otherwise the latest estimate. */
export function returnOf(s: EnrichedStrategy): number | null {
  return s.status === "launched" ? s.roi : s.estReturn;
}

export const oosFlagStyle = (level: NonNullable<EnrichedStrategy["oos"]>["level"]) => VERDICT_STYLE[level];
