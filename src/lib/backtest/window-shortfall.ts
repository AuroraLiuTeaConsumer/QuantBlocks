/**
 * Where a finished run's data covers less than the window that was asked
 * for: the market has no earlier bars (listed later, or the exchange's
 * history stops), or the latest bars aren't available yet. Shown next to the
 * run so a shorter period is never mistaken for the one requested.
 */
import { TIMEFRAME_MS, type Timeframe } from "@/lib/market-data/types";

export type WindowShortfall = { requestedStartTime?: string; requestedEndTime?: string };

/** Bars of slack: a weekly bar can open days after the date asked for, and the latest bar may still be open. */
const SLACK_BARS = 2;

export function windowShortfall(
  run: { startTime: string | null; endTime: string | null; log?: unknown },
  timeframe: string,
): WindowShortfall | null {
  const log = (run.log ?? {}) as { requestedStartTime?: unknown; requestedEndTime?: unknown };
  const tfMs = TIMEFRAME_MS[timeframe as Timeframe];
  if (!tfMs) return null;
  const slack = SLACK_BARS * tfMs;
  const t = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);
  const out: WindowShortfall = {};
  const reqStart = t(log.requestedStartTime), start = t(run.startTime);
  if (reqStart !== null && start !== null && start - reqStart > slack) out.requestedStartTime = new Date(reqStart).toISOString();
  const reqEnd = t(log.requestedEndTime), end = t(run.endTime);
  // The end only counts up to now: bars after it don't exist yet.
  if (reqEnd !== null && end !== null && Math.min(reqEnd, Date.now()) - end > slack + tfMs) out.requestedEndTime = new Date(reqEnd).toISOString();
  return out.requestedStartTime || out.requestedEndTime ? out : null;
}
