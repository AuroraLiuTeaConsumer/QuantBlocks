/**
 * Display-only downsampling for equity curves.
 *
 * Long runs store one equity point per bar (24k+ points, >1 MB of JSON) but
 * the equity chart is a few hundred pixels wide. Each bucket keeps its lowest
 * and highest point (in time order) plus the first and last point overall, so
 * every peak and trough survives and the drawn drawdown is not understated.
 * Metrics are always computed from the full series on the server; this only
 * shapes what is sent to the browser for drawing.
 */
export const DISPLAY_EQUITY_POINTS = 2000;

export function downsampleEquity<T extends { equity: number }>(points: T[], maxPoints = DISPLAY_EQUITY_POINTS): T[] {
  if (!Array.isArray(points) || points.length <= maxPoints) return points;
  const buckets = Math.max(1, Math.floor((maxPoints - 2) / 2));
  const size = (points.length - 2) / buckets;
  const out: T[] = [points[0]];
  for (let b = 0; b < buckets; b++) {
    const from = 1 + Math.floor(b * size);
    const to = Math.min(points.length - 1, 1 + Math.floor((b + 1) * size));
    if (from >= to) continue;
    let lo = from, hi = from;
    for (let i = from + 1; i < to; i++) {
      if (points[i].equity < points[lo].equity) lo = i;
      if (points[i].equity > points[hi].equity) hi = i;
    }
    if (lo === hi) out.push(points[lo]);
    else if (lo < hi) out.push(points[lo], points[hi]);
    else out.push(points[hi], points[lo]);
  }
  out.push(points[points.length - 1]);
  return out;
}

/** A run's log trimmed for the browser: display-sized curve, no debug events. */
export function displayLog(log: unknown): unknown {
  if (!log || typeof log !== "object" || Array.isArray(log)) return log;
  const { debugEvents: _debug, equityCurve, ...rest } = log as Record<string, unknown>;
  void _debug;
  return {
    ...rest,
    ...(Array.isArray(equityCurve) && {
      equityCurve: downsampleEquity(equityCurve as Array<{ equity: number }>),
      ...(equityCurve.length > DISPLAY_EQUITY_POINTS && { equityCurvePoints: equityCurve.length }),
    }),
  };
}
