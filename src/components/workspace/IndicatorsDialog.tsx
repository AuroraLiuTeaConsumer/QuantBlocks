"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { indicatorTitle } from "@/components/strategy/IndicatorLegend";
import type { IndicatorsResponse } from "@/app/api/strategies/[id]/indicators/route";
import {
  catalogEntry, defaultParams, displayCatalog, displayName, normalizeParams, type CatalogEntry, type DisplayIndicator,
} from "@/lib/chart/display-indicators";

type Section = "chart" | "strategy" | "library";

const CATEGORY_LABEL: Record<CatalogEntry["category"], string> = {
  trend: "Trend", momentum: "Momentum", volatility: "Volatility", volume: "Volume", other: "Other",
};

/**
 * Indicator picker: the shared library of display indicators (computed from
 * the candles, never part of strategy logic) plus the strategy's own
 * indicators, searchable as the list grows.
 */
export function IndicatorsDialog({
  open, onClose, displays, onChangeDisplays, strategy, active, onToggleStrategy,
}: {
  open: boolean;
  onClose: () => void;
  displays: DisplayIndicator[];
  onChangeDisplays: (next: DisplayIndicator[]) => void;
  strategy: IndicatorsResponse | null;
  active: Set<string>;
  onToggleStrategy: ((nodeId: string) => void) | null;
}) {
  const tr = useUITranslation();
  const [query, setQuery] = useState("");
  const [section, setSection] = useState<Section>("library");
  const [editing, setEditing] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const catalog = useMemo(() => displayCatalog(), []);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setEditing(null);
    requestAnimationFrame(() => search.current?.focus());
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open) return null;
  const q = query.trim().toLowerCase();
  const match = (...texts: string[]) => !q || texts.some((t) => t.toLowerCase().includes(q));
  const strategyRows = (strategy?.indicators ?? []).filter((g) => match(g.name, indicatorTitle(g.name, tr).full));
  const chartRows = displays.filter((d) => match(displayName(d), tr(catalogEntry(d.id)?.name ?? d.id)));
  const libraryRows = catalog.filter((e) => match(e.name, tr(e.name), e.description, e.category));
  // While searching, show the sections with matches (the library when none
  // match, to say so); otherwise the chosen one.
  const hits: Record<Section, number> = { chart: chartRows.length, strategy: onToggleStrategy ? strategyRows.length : 0, library: libraryRows.length };
  const anyHit = hits.chart + hits.strategy + hits.library > 0;
  const show = (s: Section) => (q ? hits[s] > 0 || (!anyHit && s === "library") : section === s);

  const add = (entry: CatalogEntry) => {
    const key = `${entry.id}-${Date.now().toString(36)}`;
    onChangeDisplays([...displays, { key, id: entry.id, params: defaultParams(entry) }]);
  };
  const remove = (key: string) => onChangeDisplays(displays.filter((d) => d.key !== key));
  const setParam = (key: string, name: string, value: string) => {
    onChangeDisplays(displays.map((d) => {
      if (d.key !== key) return d;
      const entry = catalogEntry(d.id);
      return entry ? { ...d, params: normalizeParams(entry, { ...d.params, [name]: value }) } : d;
    }));
  };

  const nav: Array<{ id: Section; label: string; count: number }> = [
    { id: "library", label: "Library", count: catalog.length },
    { id: "chart", label: "On chart", count: displays.length },
    { id: "strategy", label: "This strategy", count: strategy?.indicators.length ?? 0 },
  ];

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-[rgba(4,6,12,0.32)] px-3 pt-[10vh]" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={tr("Indicators")} onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-[76vh] w-full max-w-[640px] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-[0_18px_48px_rgba(4,6,12,0.22)]">
        <div className="flex h-12 shrink-0 items-center justify-between border-b border-line-hair px-4">
          <h2 className="text-[15px] font-medium text-ink-1">{tr("Indicators")}</h2>
          <button type="button" onClick={onClose} aria-label={tr("Close")} className="grid h-7 w-7 place-items-center rounded-md text-ink-2 hover:bg-surface-alt hover:text-ink-1">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          </button>
        </div>
        <div className="shrink-0 border-b border-line-hair px-4 py-2.5">
          <label className="flex h-9 items-center gap-2 rounded-lg border border-line bg-surface-alt px-2.5 focus-within:border-[var(--accent-line)]">
            <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" className="shrink-0 text-ink-3"><circle cx="7" cy="7" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M10.6 10.6L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
            <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr("Search")} aria-label={tr("Search indicators")}
              className="min-w-0 flex-1 bg-transparent text-[13px] text-ink-1 outline-none placeholder:text-ink-3" />
          </label>
        </div>
        <div className="flex min-h-0 flex-1">
          <nav aria-label={tr("Indicator groups")} className="hidden w-[150px] shrink-0 flex-col gap-0.5 border-r border-line-hair p-2 sm:flex">
            {nav.map((n) => (
              <button key={n.id} type="button" aria-pressed={!q && section === n.id} onClick={() => { setSection(n.id); setQuery(""); }}
                className={`flex h-8 items-center justify-between rounded-md px-2.5 text-left text-[13px] ${!q && section === n.id ? "bg-surface-alt text-ink-1" : "text-ink-2 hover:text-ink-1"}`}>
                {tr(n.label)}<span className="text-[11.5px] text-ink-3">{n.count}</span>
              </button>
            ))}
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto pb-2">
            {/* Narrow screens: the groups as tabs. */}
            <div className="flex gap-1 border-b border-line-hair px-3 py-1.5 sm:hidden">
              {nav.map((n) => (
                <button key={n.id} type="button" aria-pressed={!q && section === n.id} onClick={() => { setSection(n.id); setQuery(""); }}
                  className={`h-7 rounded-md px-2 text-[12.5px] ${!q && section === n.id ? "bg-surface-alt text-ink-1" : "text-ink-2"}`}>
                  {tr(n.label)} <span className="text-ink-3">{n.count}</span>
                </button>
              ))}
            </div>

            {show("chart") && (
              <Group title={q ? "On chart" : null}>
                {chartRows.length === 0 ? (
                  <Empty>{tr(q ? "No match on the chart." : "Nothing added yet. Pick indicators from the library.")}</Empty>
                ) : chartRows.map((d) => {
                  const entry = catalogEntry(d.id);
                  return (
                    <div key={d.key} className="border-b border-line-hair px-4 py-2 last:border-b-0">
                      <div className="flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-[13px] text-ink-1">{indicatorTitle(displayName(d), tr).full}</span>
                        {entry && entry.parameters.length > 0 && (
                          <button type="button" onClick={() => setEditing(editing === d.key ? null : d.key)} aria-expanded={editing === d.key}
                            className="h-6 rounded px-1.5 text-[12px] text-accent-ink hover:bg-surface-alt">{tr("Settings")}</button>
                        )}
                        <button type="button" onClick={() => remove(d.key)} className="h-6 rounded px-1.5 text-[12px] text-ink-2 hover:bg-surface-alt hover:text-[var(--red)]">{tr("Remove")}</button>
                      </div>
                      {editing === d.key && entry && (
                        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                          {entry.parameters.map((p) => (
                            <label key={p.name} className="flex flex-col gap-0.5 text-[11.5px] text-ink-3">
                              {tr(p.label)}
                              {p.type === "select" ? (
                                <select value={String(d.params[p.name] ?? p.default)} onChange={(e) => setParam(d.key, p.name, e.target.value)}
                                  className="h-7 rounded-md border border-line bg-surface px-1.5 text-[12.5px] text-ink-1">
                                  {p.options?.map((o) => <option key={o} value={o}>{tr(o)}</option>)}
                                </select>
                              ) : (
                                <input key={String(d.params[p.name])} type="number" defaultValue={String(d.params[p.name] ?? p.default)} min={p.min} max={p.max}
                                  step={p.type === "integer" ? 1 : "any"}
                                  onBlur={(e) => setParam(d.key, p.name, e.target.value)}
                                  onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                                  className="h-7 rounded-md border border-line bg-surface px-1.5 text-[12.5px] tabular-nums text-ink-1" />
                              )}
                            </label>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </Group>
            )}

            {show("strategy") && (
              <Group title={q ? "This strategy" : null} note={!q ? "Indicators the strategy computes. Hiding them changes only the chart." : null}>
                {!onToggleStrategy || strategyRows.length === 0 ? (
                  <Empty>{tr(q ? "No match in this strategy." : "This strategy uses no chartable indicators.")}</Empty>
                ) : strategyRows.map((g) => (
                  <label key={g.nodeId} className="flex cursor-pointer items-center gap-2.5 border-b border-line-hair px-4 py-2 text-[13px] last:border-b-0 hover:bg-surface-alt">
                    <input type="checkbox" checked={active.has(g.nodeId)} onChange={() => onToggleStrategy(g.nodeId)} className="h-3.5 w-3.5 accent-[#22a293]" />
                    <span className="min-w-0 flex-1 truncate text-ink-1">{indicatorTitle(g.name, tr).full}</span>
                    <span className="text-[11.5px] text-ink-3">{tr(g.pane === "overlay" ? "overlay" : "pane")}</span>
                  </label>
                ))}
              </Group>
            )}

            {show("library") && (
              <Group title={q ? "Library" : null} note={!q ? "Shown on every strategy's chart for reading the market; never part of strategy logic." : null}>
                {libraryRows.length === 0 ? <Empty>{tr("No indicator matches “{q}”.", { q: query })}</Empty> : (
                  <>
                    <div className="grid grid-cols-[minmax(0,1fr)_auto] px-4 pb-1 pt-2 text-[11px] uppercase tracking-[0.05em] text-ink-3">
                      <span>{tr("Indicator")}</span><span>{tr("Added")}</span>
                    </div>
                    {libraryRows.map((e) => {
                      const count = displays.filter((d) => d.id === e.id).length;
                      return (
                        <button key={e.id} type="button" onClick={() => add(e)} title={tr(e.description)}
                          className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-2 text-left hover:bg-surface-alt">
                          <span className="min-w-0">
                            <span className="block truncate text-[13px] text-ink-1">{tr(e.name)}</span>
                            <span className="block truncate text-[11.5px] text-ink-3">{tr(CATEGORY_LABEL[e.category])} · {tr(e.pane === "overlay" ? "overlay" : "pane")}</span>
                          </span>
                          <span className="flex items-center gap-2 text-[12px]">
                            {count > 0 && <span className="rounded bg-surface-alt px-1.5 text-accent-ink group-hover:bg-surface">{count}</span>}
                            <span className="grid h-6 w-6 place-items-center rounded-md border border-line text-ink-2 group-hover:border-[var(--accent-line)] group-hover:text-accent-ink" aria-hidden="true">+</span>
                          </span>
                        </button>
                      );
                    })}
                  </>
                )}
              </Group>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Group({ title, note, children }: { title: string | null; note?: string | null; children: React.ReactNode }) {
  const tr = useUITranslation();
  return (
    <section>
      {title && <h3 className="px-4 pb-1 pt-3 text-[11px] uppercase tracking-[0.05em] text-ink-3">{tr(title)}</h3>}
      {note && <p className="px-4 pt-2.5 text-[12px] text-ink-3">{tr(note)}</p>}
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <div className="px-4 py-3 text-[12.5px] text-ink-3">{children}</div>;
}
