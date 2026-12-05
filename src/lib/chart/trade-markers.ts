/**
 * Trade markers and stop/target segments for the market chart, as
 * lightweight-charts data. Pure functions (no DOM), shared by MultiPaneChart.
 */
import type { SeriesMarker, Time } from "lightweight-charts";
import { tradeLevels, tradeMarks, type AnnotatedTrade, type TradeLevel } from "./trade-annotations";

type Candle = { time: number };
type ChartTrade = AnnotatedTrade;

function isoToSec(iso: string): number | null {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return null;
  return Math.floor(ts / 1000);
}

/**
 * Finds the loaded candle that contains a time. A fill belongs to the candle
 * whose interval contains it; searching the loaded candles (rather than
 * requiring an exact open-time match) keeps markers on every interval,
 * including resampled series with gaps and candles whose open is not a
 * multiple of the interval (e.g. weekly).
 */
function candleLocator(bars: Candle[], intervalSeconds?: number) {
  const times = bars.map(bar => bar.time).sort((a, b) => a - b);
  /** Index of the candle containing `seconds`, or -1. */
  const indexOf = (seconds: number) => {
    let lo = 0, hi = times.length - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= seconds) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return found >= 0 && (!intervalSeconds || seconds < times[found] + intervalSeconds) ? found : -1;
  };
  const time = (iso: string) => {
    const seconds = isoToSec(iso);
    if (seconds == null) return null;
    if (!intervalSeconds) return seconds;
    const i = indexOf(seconds);
    return i >= 0 ? times[i] : null;
  };
  /** Candle index span of [from, to] clipped to the loaded candles; null if outside. */
  const span = (from: string, to: string | null) => {
    if (!times.length) return null;
    const a = isoToSec(from);
    const b = to == null ? times[times.length - 1] : isoToSec(to);
    if (a == null || b == null || b < times[0] || a > times[times.length - 1] + (intervalSeconds ?? 0)) return null;
    const first = a < times[0] ? 0 : Math.max(0, indexOf(a) >= 0 ? indexOf(a) : times.findIndex((t) => t >= a));
    let last = b > times[times.length - 1] ? times.length - 1 : indexOf(b);
    if (last < 0) last = Math.max(0, times.findIndex((t) => t > b) - 1);
    return last >= first ? { first, last } : null;
  };
  return { times, time, span };
}

const MARK_GREEN = "#199670";
const MARK_RED = "#d75c75";

/**
 * Entry and exit markers for trades: long entries below the candle pointing
 * up, short entries above pointing down, exits on the opposite side. Every
 * marker carries a short label ("Long", "TP1", "SL"); the selected trade's
 * carry prices and P&L.
 */
export function buildMarkers(
  trades: ChartTrade[], bars: Candle[], intervalSeconds?: number,
  opts: { selected?: ChartTrade | null; labels?: boolean; tr?: (s: string) => string } = {},
): SeriesMarker<Time>[] {
  const markers: SeriesMarker<Time>[] = [];
  const { time: candleTime } = candleLocator(bars, intervalSeconds);
  const labels = opts.labels ?? true;
  for (const t of trades) {
    const long = t.side === "long";
    const selected = t === opts.selected;
    for (const m of tradeMarks(t, opts.tr)) {
      const ts = candleTime(m.time);
      if (ts == null) continue;
      const below = (m.role === "entry") === long;
      markers.push({
        time: ts as Time,
        position: below ? "belowBar" : "aboveBar",
        shape: below ? "arrowUp" : "arrowDown",
        color: m.role === "entry" ? (long ? MARK_GREEN : MARK_RED) : m.color,
        ...(selected ? { text: m.full, size: 1.4 } : labels ? { text: m.short } : {}),
      });
    }
  }
  markers.sort((a, b) => (a.time as number) - (b.time as number));
  return markers;
}

type LevelPoint = { time: Time; value?: number };

/**
 * Stop and target segments for many trades, packed into as few line series
 * as possible: trades sharing a series are separated by a blank candle so
 * their segments do not join.
 */
export function levelLanes(
  trades: ChartTrade[], bars: Candle[], intervalSeconds: number | undefined, kind: "sl" | "tp",
): LevelPoint[][] {
  const { times, span } = candleLocator(bars, intervalSeconds);
  const segments: Array<{ first: number; last: number; price: number }> = [];
  for (const t of trades) {
    for (const l of tradeLevels(t)) {
      if (l.kind !== kind) continue;
      const s = span(l.from, l.to);
      if (!s) continue;
      // A single-candle level still shows as a short segment.
      const last = s.last > s.first ? s.last : Math.min(times.length - 1, s.first + 1);
      if (last > s.first) segments.push({ first: s.first, last, price: l.price });
    }
  }
  segments.sort((a, b) => a.first - b.first || a.last - b.last);
  const lanes: Array<{ end: number; points: LevelPoint[] }> = [];
  for (const seg of segments) {
    let lane = lanes.find((l) => l.end + 1 < seg.first);
    if (!lane) { lane = { end: -2, points: [] }; lanes.push(lane); }
    if (lane.end >= 0) lane.points.push({ time: times[lane.end + 1] as Time }); // gap
    lane.points.push({ time: times[seg.first] as Time, value: seg.price }, { time: times[seg.last] as Time, value: seg.price });
    lane.end = seg.last;
  }
  return lanes.map((l) => l.points);
}

/** Levels of one trade with their candle spans. */
export function selectedLevels(trade: ChartTrade, bars: Candle[], intervalSeconds?: number) {
  const { times, span } = candleLocator(bars, intervalSeconds);
  return tradeLevels(trade).flatMap((l: TradeLevel) => {
    const s = span(l.from, l.to);
    if (!s) return [];
    const last = s.last > s.first ? s.last : Math.min(times.length - 1, s.first + 1);
    return [{ ...l, points: [{ time: times[s.first] as Time, value: l.price }, ...(last > s.first ? [{ time: times[last] as Time, value: l.price }] : [])] }];
  });
}

