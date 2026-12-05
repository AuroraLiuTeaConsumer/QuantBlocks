"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { parseIndicatorLabel } from "@/lib/indicators/names";

type Translate = ReturnType<typeof useUITranslation>;
/**
 * Display parts of an indicator label such as "SMA (period 20)": a short
 * name, its parameter values for quiet display ("20"), and the full form
 * with parameter names for details and tooltips.
 */
export function indicatorTitle(name: string, tr: Translate) {
  const label = parseIndicatorLabel(name);
  const translated = tr(name.replace(/\s*\([^()]*\)$/, ""));
  // A translated full name (zh) wins; otherwise the concise English name.
  const short = translated !== name.replace(/\s*\([^()]*\)$/, "") ? translated : tr(label.name);
  // Up to three values read at a glance ("20 close"); beyond that, bare numbers
  // stop meaning anything, so only the count shows and the details hover.
  const values = label.params.length <= 3
    ? label.params.map(([, v]) => tr(v)).join(" ")
    : tr("{n} params", { n: label.params.length });
  const full = label.params.length ? `${short} (${label.params.map(([k, v]) => (k ? `${tr(k)} ${tr(v)}` : tr(v))).join(", ")})` : short;
  return { short, values, full, params: label.params };
}

type LegendGroup = {
  id: string;
  name: string;
  fields: { id: string; label: string; color: string; value?: string }[];
};

export function IndicatorLegend({ groups }: { groups: LegendGroup[] }) {
  const tr = useUITranslation();
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const line = useRef<HTMLSpanElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [compact, setCompact] = useState(false);

  useEffect(() => {
    const host = button.current,
      content = line.current;
    if (!host || !content) return;
    const measure = () =>
      setCompact(content.scrollWidth + 22 > (host.parentElement?.clientWidth ?? host.clientWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(host.parentElement ?? host);
    observer.observe(content);
    return () => observer.disconnect();
  }, [groups.length]);

  if (!groups.length) return null;
  const swatch = (color: string) => (
    <i
      aria-hidden="true"
      className="inline-block h-0.5 w-2 shrink-0"
      style={{ backgroundColor: color }}
    />
  );
  const fields = groups.flatMap((g) => g.fields);
  return (
    <div className="pointer-events-none relative min-w-0 max-w-full text-[11px] leading-5 text-ink-2">
      <button
        ref={button}
        type="button"
        popoverTarget={id}
        aria-label={tr("Indicator details")}
        className="pointer-events-auto relative flex max-w-full items-center gap-1 overflow-hidden rounded bg-surface/90 px-1 text-left hover:bg-surface-alt"
        onClick={() => {
          const rect = button.current?.getBoundingClientRect();
          if (!rect || !popup.current) return;
          const style = popup.current.style;
          style.left =
            Math.max(
              8,
              Math.min(rect.left, window.innerWidth - Math.min(320, window.innerWidth - 16) - 8),
            ) + "px";
          if (window.innerHeight - rect.bottom < 180 && rect.top > 180) {
            style.top = "auto";
            style.bottom = window.innerHeight - rect.top + 4 + "px";
          } else {
            style.bottom = "auto";
            style.top = rect.bottom + 4 + "px";
          }
        }}
      >
        <span
          ref={line}
          aria-hidden={compact}
          className={`flex w-max shrink-0 items-center gap-2 whitespace-nowrap ${compact ? "invisible absolute" : ""}`}
        >
          {groups.map((g) => (
            <span className="flex items-center gap-1" key={g.id}>
              {g.name && (() => {
                const t = indicatorTitle(g.name, tr);
                return <span title={t.full}>{t.short}{t.values && <span className="ml-1 text-ink-3">{t.values}</span>}</span>;
              })()}
              {g.fields.map((f) => (
                <span key={f.id} className="flex items-center gap-1">
                  {swatch(f.color)}
                  {g.fields.length > 1 || !g.name ? tr(f.label) : ""}
                  {f.value}
                </span>
              ))}
            </span>
          ))}
        </span>
        {compact && (
          <>
            <span className="truncate">
              {indicatorTitle(groups[0].name, tr).short || tr("Indicators")}
            </span>
            <span className="shrink-0 tabular-nums text-ink-3">· {fields.length}</span>
          </>
        )}
        <span aria-hidden="true" className="shrink-0 text-ink-3">
          ⌄
        </span>
      </button>
      <div
        id={id}
        ref={popup}
        popover="auto"
        className="pointer-events-auto fixed m-0 max-h-[40dvh] w-80 max-w-[calc(100vw-16px)] overflow-auto rounded-lg border border-line bg-surface p-2.5 text-xs text-ink-1 shadow-md"
      >
        {groups.map((g) => (
          <div key={g.id} className="mb-2 last:mb-0">
            <div className="mb-1 break-words font-medium">{indicatorTitle(g.name, tr).full}</div>
            {g.fields.map((f) => (
              <div key={f.id} className="flex items-center gap-1.5 py-0.5">
                {swatch(f.color)}
                <span className="min-w-0 break-words">{tr(f.label)}</span>
                <span className="ml-auto tabular-nums">{f.value}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
