"use client";

import { useMemo, useRef, useState } from "react";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import { fmtCompactTime, fmtShortDate, fmtUsd } from "./format";

/** A closed trade the chart can point at (times are ISO). */
export type EquityTrade = { key: string; side: string; entryTime: string; exitTime: string | null; entryPrice: number; exitPrice: number | null; pnl: number };

type Pt = { t: number; v: number };

const W = 600;

// Keep each column's extrema in time order, including the boundary points.
function displayPoints(points: Pt[], x: (time: number) => number): Pt[] {
  if (points.length <= 4 * W) return points;
  const result: Pt[] = [];
  for (let first = 0; first < points.length;) {
    const column = Math.floor(x(points[first].t));
    let low = first, high = first, next = first + 1;
    while (next < points.length && Math.floor(x(points[next].t)) === column) {
      if (points[next].v < points[low].v) low = next;
      if (points[next].v > points[high].v) high = next;
      next++;
    }
    for (const index of new Set([first, Math.min(low, high), Math.max(low, high), next - 1])) {
      result.push(points[index]);
    }
    first = next;
  }
  return result;
}

/**
 * Equity curve with the out-of-sample window shaded, plus drawdown and an
 * optional benchmark. Pure SVG so it scales with the panel.
 */
export function EquitySplitChart({
  equity,
  benchmark,
  splitTime,
  height = 156,
  benchLabel,
  trades,
  onPick,
}: {
  equity: Array<{ time: string | number; equity: number }>;
  benchmark?: Array<{ time: number; value: number }>;
  splitTime?: string | null;
  height?: number;
  benchLabel: string;
  /** Closed trades; hovering shows the one open at that time, clicking locates it. */
  trades?: EquityTrade[];
  /** Click: locate this moment (and its trade, if any) on the market chart. */
  onPick?: (timeIso: string, trade: EquityTrade | null) => void;
}) {
  const { lang } = useLang();
  const tr = useUITranslation();
  const H = height;
  const boxRef = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; t: number; v: number; trade: EquityTrade | null } | null>(null);
  const model = useMemo(() => {
    const pts: Pt[] = equity
      .map((p) => ({ t: typeof p.time === "number" ? p.time * 1000 : new Date(p.time).getTime(), v: p.equity }))
      .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v))
      .sort((a, b) => a.t - b.t);
    if (pts.length < 2) return null;
    const t0 = pts[0].t;
    const t1 = pts[pts.length - 1].t;
    const start = pts[0].v;
    const bench: Pt[] = (benchmark ?? [])
      .map((b) => ({ t: b.time * 1000, v: b.value }))
      .filter((b) => b.t >= t0 && b.t <= t1);
    const benchScaled = bench.length > 1 ? bench.map((b) => ({ t: b.t, v: (b.v / bench[0].v) * start })) : [];
    let lo = start, hi = start;
    for (const series of [pts, benchScaled]) {
      for (const p of series) {
        lo = Math.min(lo, p.v);
        hi = Math.max(hi, p.v);
      }
    }
    const span = hi - lo || 1;
    const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
    const y = (v: number) => H - 6 - ((v - lo) / span) * (H - 12);
    const path = (xs: Pt[], scale = y) => displayPoints(xs, x)
      .map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)} ${scale(p.v).toFixed(1)}`).join("");
    let peak = -Infinity;
    const drawdowns = pts.map(p => {
      peak = Math.max(peak, p.v);
      return {t: p.t, v: peak > 0 ? (peak - p.v) / peak : 0};
    });
    const dd = path(drawdowns, v => H - Math.min(0.35, v) * H) + `L${W} ${H}L0 ${H}Z`;
    const split = splitTime ? new Date(splitTime).getTime() : NaN;
    const splitX = Number.isFinite(split) && split > t0 && split < t1 ? x(split) : null;
    return {
      eq: path(pts),
      bench: benchScaled.length > 1 ? path(benchScaled) : null,
      dd,
      splitX,
      isRange: `${fmtShortDate(new Date(t0).toISOString(), lang)} – ${splitX != null ? fmtShortDate(new Date(split).toISOString(), lang) : fmtShortDate(new Date(t1).toISOString(), lang)}`,
      oosRange: splitX != null ? `${fmtShortDate(new Date(split).toISOString(), lang)} – ${fmtShortDate(new Date(t1).toISOString(), lang)}` : null,
      last: pts[pts.length - 1].v,
      pts, t0, t1, x, y,
      ticks: Array.from({ length: 5 }, (_, i) => t0 + ((t1 - t0) * (i + 0.5)) / 5),
    };
  }, [equity, benchmark, splitTime, H, lang]);

  const spansHours = model ? model.t1 - model.t0 < 3 * 86_400_000 : false;
  const tickLabel = (t: number) => (spansHours ? fmtCompactTime(new Date(t).toISOString()) : fmtShortDate(new Date(t).toISOString(), lang));
  const sortedTrades = useMemo(
    () => (trades ?? []).filter((t) => t.exitTime).map((t) => ({ t, a: Date.parse(t.entryTime), b: Date.parse(t.exitTime!) })).sort((p, q) => p.a - q.a),
    [trades],
  );
  /** The trade open at `time`, else the one that closed most recently before it. */
  const tradeAt = (time: number) => {
    let best: (typeof sortedTrades)[number] | null = null;
    for (const s of sortedTrades) {
      if (s.a <= time && time <= s.b) return s.t;
      if (s.b <= time && (!best || s.b > best.b)) best = s;
    }
    return best && time - best.b < (model ? (model.t1 - model.t0) / 60 : 0) ? best.t : null;
  };
  const pointAt = (clientX: number) => {
    const el = boxRef.current;
    if (!el || !model) return null;
    const r = el.getBoundingClientRect();
    const frac = Math.min(1, Math.max(0, (clientX - r.left) / r.width));
    const t = model.t0 + frac * (model.t1 - model.t0);
    // Nearest stored equity point (binary search on time).
    let lo = 0, hi = model.pts.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (model.pts[mid].t < t) lo = mid + 1; else hi = mid; }
    const p = lo > 0 && Math.abs(model.pts[lo - 1].t - t) < Math.abs(model.pts[lo].t - t) ? model.pts[lo - 1] : model.pts[lo];
    return { x: frac * 100, t: p.t, v: p.v, trade: tradeAt(p.t) };
  };

  if (!model) {
    return <div className="flex items-center justify-center text-[12px] text-ink-3" style={{ height: H }}>{tr("No equity curve for this run.")}</div>;
  }

  const pct = model.splitX != null ? (model.splitX / W) * 100 : null;
  return (
    <div className="flex min-w-0 flex-col">
      <div className="mb-1 flex flex-wrap gap-3.5 text-[12px] text-ink-2">
        <span><span className="mr-1 inline-block h-[2px] w-2.5 align-middle bg-accent-line" />{tr("Strategy")} <span className="text-ink-3">{fmtUsd(model.last, 0)}</span></span>
        {model.bench && <span><span className="mr-1 inline-block h-[2px] w-2.5 align-middle bg-ink-4" />{benchLabel}</span>}
        <span><span className="mr-1 inline-block h-1.5 w-2.5 align-middle bg-[#f7d3da]" />{tr("Drawdown")}</span>
        {pct != null && <span><span className="mr-1 inline-block h-2 w-2.5 align-middle bg-[#e6eded]" />{tr("Out-of-sample")}</span>}
      </div>
      <div
        ref={boxRef}
        className={`relative ${onPick ? "cursor-crosshair" : ""}`}
        onMouseMove={(e) => setHover(pointAt(e.clientX))}
        onMouseLeave={() => setHover(null)}
        onClick={(e) => { const p = pointAt(e.clientX); if (p && onPick) onPick(new Date(p.t).toISOString(), p.trade); }}
        title={onPick ? tr("Click to show this moment on the market chart") : undefined}
      >
        <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" className="block">
          {model.splitX != null && <rect x={model.splitX} y={0} width={W - model.splitX} height={H} fill="#eef3f3" />}
          <path d={`M0 ${H / 3}H${W}M0 ${(2 * H) / 3}H${W}`} stroke="#e6eded" />
          <path d={model.dd} fill="#f7d3da" fillOpacity={0.8} />
          {model.bench && <path d={model.bench} fill="none" stroke="#a8b0b0" strokeWidth={1.2} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
          <path d={model.eq} fill="none" stroke="#22a293" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
          {model.splitX != null && <path d={`M${model.splitX} 0V${H}`} stroke="#2f3837" strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
          {hover?.trade && (() => {
            const a = model.x(Math.max(model.t0, Date.parse(hover.trade.entryTime)));
            const b = model.x(Math.min(model.t1, Date.parse(hover.trade.exitTime ?? hover.trade.entryTime)));
            return <rect x={a} y={0} width={Math.max(1, b - a)} height={H} fill={hover.trade.pnl >= 0 ? "#199670" : "#d75c75"} fillOpacity={0.12} />;
          })()}
          {hover && <path d={`M${(hover.x / 100) * W} 0V${H}`} stroke="#697270" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
          {hover && <circle cx={model.x(hover.t)} cy={model.y(hover.v)} r={3} fill="#22a293" vectorEffect="non-scaling-stroke" />}
        </svg>
        {hover && (
          <div
            className="pointer-events-none absolute top-6 z-10 whitespace-nowrap rounded-md border border-line bg-surface px-2 py-1 text-[11.5px] shadow-[0_4px_12px_rgba(4,6,12,0.1)]"
            style={hover.x > 60 ? { right: `${100 - hover.x + 1}%` } : { left: `${hover.x + 1}%` }}
          >
            <div className="text-ink-2">{fmtCompactTime(new Date(hover.t).toISOString())} · <span className="text-ink-1">{fmtUsd(hover.v, 0)}</span></div>
            {hover.trade ? (
              <div style={{ color: hover.trade.pnl >= 0 ? "var(--green)" : "var(--red)" }}>
                {tr(hover.trade.side === "short" ? "Short" : "Long")} {fmtCompactTime(hover.trade.entryTime)} → {fmtCompactTime(hover.trade.exitTime)} · {fmtUsd(hover.trade.pnl, 2, true)}
              </div>
            ) : <div className="text-ink-3">{tr("Flat")}</div>}
            {onPick && <div className="text-ink-3">{tr("Click to locate on chart")}</div>}
          </div>
        )}
        <span className="absolute left-1.5 top-1 rounded-[3px] bg-white/85 px-1 text-[11.5px] text-ink-2">
          {tr("In-sample")} · {model.isRange}
        </span>
        {pct != null && model.oosRange && (
          <span
            className="absolute top-1 ml-1.5 whitespace-nowrap rounded-[3px] bg-[rgba(238,243,243,0.9)] px-1 text-[11.5px] text-ink-1"
            style={pct > 55 ? { right: 4 } : { left: `${pct}%` }}
          >
            {tr("Out-of-sample")} · {model.oosRange}
          </span>
        )}
      </div>
      <div className="relative h-4 text-[11px] text-ink-3" aria-hidden="true">
        {model.ticks.map((t) => (
          <span key={t} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: `${((t - model.t0) / (model.t1 - model.t0 || 1)) * 100}%` }}>
            {tickLabel(t)}
          </span>
        ))}
      </div>
    </div>
  );
}
