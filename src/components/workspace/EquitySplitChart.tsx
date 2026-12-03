"use client";

import { useMemo } from "react";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import { fmtShortDate, fmtUsd } from "./format";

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
}: {
  equity: Array<{ time: string | number; equity: number }>;
  benchmark?: Array<{ time: number; value: number }>;
  splitTime?: string | null;
  height?: number;
  benchLabel: string;
}) {
  const { lang } = useLang();
  const tr = useUITranslation();
  const H = height;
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
    };
  }, [equity, benchmark, splitTime, H, lang]);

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
      <div className="relative">
        <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" className="block">
          {model.splitX != null && <rect x={model.splitX} y={0} width={W - model.splitX} height={H} fill="#eef3f3" />}
          <path d={`M0 ${H / 3}H${W}M0 ${(2 * H) / 3}H${W}`} stroke="#e6eded" />
          <path d={model.dd} fill="#f7d3da" fillOpacity={0.8} />
          {model.bench && <path d={model.bench} fill="none" stroke="#a8b0b0" strokeWidth={1.2} strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />}
          <path d={model.eq} fill="none" stroke="#22a293" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
          {model.splitX != null && <path d={`M${model.splitX} 0V${H}`} stroke="#2f3837" strokeWidth={1} strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />}
        </svg>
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
    </div>
  );
}
