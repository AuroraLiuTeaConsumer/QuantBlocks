"use client";

import { useEffect, useRef, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { ChartType } from "@/lib/chart/display-indicators";

const TYPES: Array<{ id: ChartType; label: string; group: number }> = [
  { id: "bars", label: "OHLC bars", group: 0 },
  { id: "candles", label: "Candles", group: 0 },
  { id: "hollow", label: "Hollow candles", group: 0 },
  { id: "heikinAshi", label: "Heikin Ashi", group: 0 },
  { id: "line", label: "Line", group: 1 },
  { id: "area", label: "Area", group: 1 },
  { id: "baseline", label: "Baseline", group: 1 },
];

export function ChartTypeIcon({ type }: { type: ChartType }) {
  const common = { width: 18, height: 18, viewBox: "0 0 18 18", fill: "none", stroke: "currentColor", strokeWidth: 1.3, "aria-hidden": true } as const;
  switch (type) {
    case "bars":
      return <svg {...common}><path d="M5 3v11M3 5h2M5 11h2M12 5v10M10 7h2M12 13h2" /></svg>;
    case "hollow":
      return <svg {...common}><path d="M5.5 2v3M5.5 12v4M12.5 3v2M12.5 13v2" /><rect x="3.5" y="5" width="4" height="7" rx=".5" /><rect x="10.5" y="5" width="4" height="8" rx=".5" fill="currentColor" /></svg>;
    case "heikinAshi":
      return <svg {...common}><path d="M5.5 2v3M5.5 12v4M12.5 3v3M12.5 12v3" /><rect x="3.5" y="5" width="4" height="7" rx=".5" fill="currentColor" /><rect x="10.5" y="6" width="4" height="6" rx=".5" fill="currentColor" opacity=".45" /></svg>;
    case "line":
      return <svg {...common}><path d="M2 13l4-5 3.5 3L16 4" /></svg>;
    case "area":
      return <svg {...common}><path d="M2 13l4-5 3.5 3L16 4" /><path d="M2 13l4-5 3.5 3L16 4v11H2z" fill="currentColor" opacity=".18" stroke="none" /></svg>;
    case "baseline":
      return <svg {...common}><path d="M2 9h14" strokeDasharray="2 1.6" opacity=".7" /><path d="M2 12l3.5-5 3 4L12 5l4 3" /></svg>;
    default:
      return <svg {...common}><path d="M5.5 2v3M5.5 12v4M12.5 3v2M12.5 13v2" /><rect x="3.5" y="5" width="4" height="7" rx=".5" fill="currentColor" /><rect x="10.5" y="5" width="4" height="8" rx=".5" /></svg>;
  }
}

/** Chart type picker (candles, bars, line, …) with the trade-levels switch. */
export function ChartTypeMenu({
  value, onChange, tradeLevels, onTradeLevels,
}: {
  value: ChartType;
  onChange: (t: ChartType) => void;
  tradeLevels: boolean;
  onTradeLevels: (on: boolean) => void;
}) {
  const tr = useUITranslation();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", key); };
  }, [open]);
  const current = TYPES.find((t) => t.id === value) ?? TYPES[1];
  return (
    <div ref={root} className="relative shrink-0">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-haspopup="menu"
        title={tr("Chart type: {type}", { type: tr(current.label) })} aria-label={tr("Chart type: {type}", { type: tr(current.label) })}
        className={`grid h-7 w-8 place-items-center rounded-md ${open ? "bg-surface-alt text-ink-1" : "text-ink-1 hover:bg-surface-alt"}`}>
        <ChartTypeIcon type={value} />
      </button>
      {open && (
        <div role="menu" className="absolute left-0 top-8 z-40 w-[200px] rounded-lg border border-line bg-surface py-1 shadow-[0_8px_24px_rgba(4,6,12,0.14)]">
          {TYPES.map((t, i) => (
            <div key={t.id}>
              {i > 0 && TYPES[i - 1].group !== t.group && <div className="my-1 h-px bg-line-hair" />}
              <button type="button" role="menuitemradio" aria-checked={value === t.id} onClick={() => { onChange(t.id); setOpen(false); }}
                className={`flex h-8 w-full items-center gap-2.5 px-3 text-left text-[13px] hover:bg-surface-alt ${value === t.id ? "text-accent-ink" : "text-ink-1"}`}>
                <ChartTypeIcon type={t.id} />{tr(t.label)}
              </button>
            </div>
          ))}
          <div className="my-1 h-px bg-line-hair" />
          <label className="flex h-8 cursor-pointer items-center gap-2.5 px-3 text-[13px] text-ink-1 hover:bg-surface-alt" title={tr("Stop-loss and take-profit segments for every trade; the selected trade always shows its levels.")}>
            <input type="checkbox" checked={tradeLevels} onChange={(e) => onTradeLevels(e.target.checked)} className="h-3.5 w-3.5 accent-[#22a293]" />
            {tr("Trade SL/TP levels")}
          </label>
        </div>
      )}
    </div>
  );
}
