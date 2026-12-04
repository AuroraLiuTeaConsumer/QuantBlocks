import { z } from "zod";

/**
 * Backtest setup saved on the strategy (Strategy.backtestSettings).
 *
 * Every field is optional: a missing value means "use the workspace default"
 * (DEFAULT_CONFIG for capital and fees, 0 bps slippage, the last 90 days,
 * a 70/30 in-sample / out-of-sample split).
 */
export const backtestSettingsSchema = z.object({
  initialCapital: z.number().positive().max(1e12).optional(),
  feeBps: z.number().min(0).max(1000).optional(),
  slippageBps: z.number().min(0).max(1000).optional(),
  /** Inclusive UTC calendar dates, YYYY-MM-DD. */
  fromDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  toDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** In-sample share of the window; the rest is held out. */
  trainFraction: z.number().gt(0).lt(1).optional(),
}).strip().refine((s) => !s.fromDate || !s.toDate || s.fromDate <= s.toDate, {
  message: "The backtest start date must be on or before the end date.",
});

export type BacktestSettings = z.infer<typeof backtestSettingsSchema>;

/** Parse stored settings leniently: a corrupt value falls back to defaults. */
export function readBacktestSettings(value: unknown): BacktestSettings {
  const parsed = backtestSettingsSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : {};
}

/** Human-readable list for prompts and change summaries. */
export function describeBacktestSettings(s: BacktestSettings): string {
  const parts: string[] = [];
  if (s.initialCapital != null) parts.push(`starting capital $${s.initialCapital}`);
  if (s.feeBps != null) parts.push(`fees ${s.feeBps} bps per side`);
  if (s.slippageBps != null) parts.push(`slippage ${s.slippageBps} bps per side`);
  if (s.fromDate || s.toDate) parts.push(`period ${s.fromDate ?? "…"} → ${s.toDate ?? "today"}`);
  if (s.trainFraction != null) parts.push(`out-of-sample hold-out ${Math.round((1 - s.trainFraction) * 100)}%`);
  return parts.join(", ");
}

/** Backtest request options (POST /backtests body) for a saved setup. */
export function settingsToRunOptions(s: BacktestSettings): {
  initialCapital?: number;
  feeBps?: number;
  slippageBps?: number;
  trainFraction?: number;
  startTime?: string;
  endTime?: string;
} {
  const end = s.toDate ? new Date(`${s.toDate}T00:00:00.000Z`) : null;
  if (end) end.setUTCDate(end.getUTCDate() + 1); // inclusive end date
  return {
    ...(s.initialCapital != null && { initialCapital: s.initialCapital }),
    ...(s.feeBps != null && { feeBps: s.feeBps }),
    ...(s.slippageBps != null && { slippageBps: s.slippageBps }),
    ...(s.trainFraction != null && { trainFraction: s.trainFraction }),
    ...(s.fromDate && { startTime: `${s.fromDate}T00:00:00.000Z` }),
    ...(end && { endTime: end.toISOString() }),
  };
}

/** Inverse of settingsToRunOptions, for options sent by the workspace. */
export function runOptionsToSettings(o: {
  initialCapital?: number;
  feeBps?: number;
  slippageBps?: number;
  trainFraction?: number;
  startTime?: string;
  endTime?: string;
}): BacktestSettings {
  return {
    ...(o.initialCapital != null && { initialCapital: o.initialCapital }),
    ...(o.feeBps != null && { feeBps: o.feeBps }),
    ...(o.slippageBps != null && { slippageBps: o.slippageBps }),
    ...(o.trainFraction != null && { trainFraction: o.trainFraction }),
    ...(o.startTime && { fromDate: o.startTime.slice(0, 10) }),
    ...(o.endTime && { toDate: new Date(Date.parse(o.endTime) - 1).toISOString().slice(0, 10) }),
  };
}

/** JSON schema for the AI builder's backtestSettings patch. */
export const backtestSettingsJsonSchema = {
  type: "object",
  properties: {
    initialCapital: { type: "number", description: "Starting capital in USD" },
    feeBps: { type: "number", description: "Trading fee per side in basis points (0.05% = 5)" },
    slippageBps: { type: "number", description: "Slippage per side in basis points" },
    fromDate: { type: "string", description: "Backtest start date, YYYY-MM-DD (UTC, inclusive)" },
    toDate: { type: "string", description: "Backtest end date, YYYY-MM-DD (UTC, inclusive)" },
    trainFraction: { type: "number", description: "In-sample share of the window; a 30% out-of-sample hold-out is 0.7" },
  },
  additionalProperties: false,
} as const;
