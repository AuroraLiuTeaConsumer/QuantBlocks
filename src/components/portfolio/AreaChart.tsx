"use client";

import { useRef, useState, useEffect, useId } from "react";

type AreaChartProps = {
  data: number[];
  height?: number;
};

function toPoints(
  data: number[],
  w: number,
  h: number
): { x: number; y: number }[] {
  const min = Math.min(...data);
  const max = Math.max(...data);
  const range = max - min || 1;
  const padY = h * 0.06; // 6% vertical padding
  return data.map((v, i) => ({
    x: data.length > 1 ? (i / (data.length - 1)) * w : w / 2,
    y: h - padY - ((v - min) / range) * (h - padY * 2),
  }));
}

/**
 * Responsive SVG area chart with gradient fill, end-dot, and dashed gridlines.
 * Uses ResizeObserver to adapt to container width.
 */
export function AreaChart({ data, height = 160 }: AreaChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(300);
  const uid = useId().replace(/[:\s]/g, "");

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setW(el.clientWidth || 300);
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0) setW(rect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const h = height;
  const positive = data.length < 2 || data[data.length - 1] >= data[0];
  const color = positive ? "var(--green)" : "var(--red)";
  const gradId = `ag-${uid}`;

  if (data.length < 2) {
    return <div ref={containerRef} style={{ height }} className="w-full" />;
  }

  const pts = toPoints(data, w, h);
  const first = pts[0];
  const last = pts[pts.length - 1];

  const areaD =
    `M ${first.x.toFixed(1)} ${h} ` +
    `L ${first.x.toFixed(1)} ${first.y.toFixed(1)} ` +
    pts
      .slice(1)
      .map((p) => `L ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
      .join(" ") +
    ` L ${last.x.toFixed(1)} ${h} Z`;

  const linePoints = pts
    .map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(" ");

  // 4 dashed horizontal gridlines at 20%, 40%, 60%, 80% vertical positions
  const gridPcts = [0.2, 0.4, 0.6, 0.8];

  return (
    <div ref={containerRef} className="w-full" style={{ height }}>
      <svg
        width={w}
        height={h}
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        fill="none"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.22" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>

        {/* Dashed gridlines */}
        {gridPcts.map((pct) => (
          <line
            key={pct}
            x1="0"
            y1={h * pct}
            x2={w}
            y2={h * pct}
            stroke="var(--border)"
            strokeWidth="1"
            strokeDasharray="3,3"
          />
        ))}

        {/* Area fill */}
        <path d={areaD} fill={`url(#${gradId})`} />

        {/* Line stroke */}
        <polyline
          points={linePoints}
          stroke={color}
          strokeWidth="2"
          fill="none"
        />

        {/* End dot */}
        <circle cx={last.x} cy={last.y} r="3.5" fill={color} />
      </svg>
    </div>
  );
}
