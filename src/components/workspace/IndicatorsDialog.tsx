"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { indicatorTitle } from "@/components/strategy/IndicatorLegend";
import type { IndicatorsResponse, IndicatorSeriesGroup } from "@/app/api/strategies/[id]/indicators/route";
import {
  catalogEntry, defaultParams, displayCatalog, displayLayout, displayName, normalizeParams, type CatalogEntry, type DisplayIndicator,
} from "@/lib/chart/display-indicators";
import { indicatorDefinition } from "@/lib/indicators/custom-node";
import type { IndicatorNodeConfig, IndicatorParameterSchema } from "@/lib/indicators/types";
import { NodeDataSchemas, type NodeType, type StrategyGraph, type StrategyNode } from "@/lib/strategy/graphTypes";
import { changedSinceRun, type IndicatorSnapshot } from "@/lib/backtest/indicator-snapshot";
import { MyIndicatorRow, useMyIndicators } from "./MyIndicators";

type Tr = ReturnType<typeof useUITranslation>;
type Section = "library" | "mine" | "chart" | "strategy";
type Params = Record<string, number | string>;

const iconBtn = "grid h-7 w-7 shrink-0 place-items-center rounded text-ink-3 hover:text-ink-1";
const header = "px-5 pb-1.5 pt-3 text-[11px] uppercase tracking-[0.06em] text-ink-3";
const inputCls = "h-7 w-full rounded-md border border-line bg-surface px-2 text-[12.5px] tabular-nums text-ink-1 outline-none focus:border-[var(--accent-line)]";

/** The strategy indicator a chart series group came from, if it is a graph node. */
function nodeFor(graph: StrategyGraph | null | undefined, g: IndicatorSeriesGroup): StrategyNode | undefined {
  const n = graph?.nodes.find((x) => x.id === g.nodeId);
  return n && (n.type === "indicator" || n.type === "rsi") ? n : undefined;
}

/** Editable parameters of a strategy node, with their current values. */
function nodeParams(n: StrategyNode): { schema: IndicatorParameterSchema[]; values: Params; name: string; custom: boolean } {
  const d = n.data as Record<string, unknown>;
  if (n.type === "rsi") {
    return { schema: [{ name: "period", label: "Period", type: "integer", default: 14, min: 1 }], values: { period: Number(d.period ?? 14) }, name: "RSI", custom: false };
  }
  const cfg = d as unknown as IndicatorNodeConfig;
  const def = indicatorDefinition(cfg);
  const values: Params = { ...(cfg.params ?? {}) };
  // Custom (Python) indicators: numbers edit as numbers, text as free text.
  const schema: IndicatorParameterSchema[] = def
    ? def.parameters.map((p) => (typeof (values[p.name] ?? p.default) === "string" && !(p.type === "select" && (p.options?.length ?? 0) > 1) ? { ...p, type: "select", options: [] } : p))
    : Object.entries(values).map(([name, v]) => ({ name, label: name, type: typeof v === "number" ? "float" : "select", default: v, options: [] }));
  return { schema, values, name: cfg.indicatorName?.trim() || def?.name || cfg.indicatorId, custom: !!cfg.customDefinition || cfg.indicatorId.startsWith("custom:") };
}

/** What a strategy indicator feeds: entries, exits or both. */
function roleOf(graph: StrategyGraph | null | undefined, nodeId: string): string | null {
  if (!graph) return null;
  const types = new Map(graph.nodes.map((n) => [n.id, n.type]));
  const seen = new Set<string>([nodeId]);
  const queue = [nodeId];
  let entry = false, exit = false;
  while (queue.length) {
    const id = queue.shift()!;
    for (const e of graph.edges) {
      if (e.source !== id || seen.has(e.target)) continue;
      seen.add(e.target);
      const t = types.get(e.target);
      if (t === "open_position") entry = true;
      else if (t === "close_position") exit = true;
      else queue.push(e.target);
    }
  }
  return entry && exit ? "Entry & exit" : entry ? "Entry" : exit ? "Exit" : null;
}

const same = (a: Params | undefined, b: Params) =>
  !!a && Object.keys({ ...a, ...b }).every((k) => String(a[k] ?? "") === String(b[k] ?? ""));

const titleOf = (name: string, values: Params) =>
  Object.keys(values).length ? `${name} (${Object.entries(values).map(([k, v]) => `${k} ${v}`).join(", ")})` : name;

/**
 * Indicators dialog. Chart indicators (computed from the candles, shared by
 * every strategy, never part of a strategy) and the strategy's own
 * indicators are kept apart: editing a strategy indicator saves the strategy
 * the same way the parameter workshop does and leaves the last backtest as
 * it was, flagged "Not backtested" until it is rerun.
 */
export function IndicatorsDialog({
  open, onClose, displays, onChangeDisplays, strategy, active, onToggleStrategy, graph, onSaveGraph, lockedReason, backtested, onCreateIndicator,
}: {
  open: boolean;
  onClose: () => void;
  displays: DisplayIndicator[];
  onChangeDisplays: (next: DisplayIndicator[]) => void;
  strategy: IndicatorsResponse | null;
  active: Set<string>;
  onToggleStrategy: ((nodeId: string) => void) | null;
  /** Saved strategy graph; with onSaveGraph, strategy indicators become editable. */
  graph?: StrategyGraph | null;
  onSaveGraph?: ((graph: StrategyGraph) => Promise<void>) | null;
  lockedReason?: string | null;
  /** Indicator parameters of the last backtest, by node id. */
  backtested?: IndicatorSnapshot | null;
  /** Opens the custom (Python) indicator editor. */
  onCreateIndicator?: (() => void) | null;
}) {
  const tr = useUITranslation();
  const [query, setQuery] = useState("");
  const [section, setSection] = useState<Section>("library");
  const [editing, setEditing] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const catalog = useMemo(() => displayCatalog(), []);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const mine = useMyIndicators(open, tr);

  // Reset only when the dialog opens, not on every parent render.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setEditing(null);
    requestAnimationFrame(() => search.current?.focus());
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); closeRef.current(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open]);

  if (!open) return null;
  const q = query.trim().toLowerCase();
  const match = (...texts: string[]) => !q || texts.some((t) => t.toLowerCase().includes(q));
  const strategyGroups = onToggleStrategy ? strategy?.indicators ?? [] : [];
  const strategyRows = strategyGroups.filter((g) => {
    const node = nodeFor(graph, g);
    return match(g.name, indicatorTitle(g.name, tr).full, node ? nodeParams(node).name : "");
  });
  const chartRows = displays.filter((d) => match(displayName(d), tr(catalogEntry(d.id)?.name ?? d.id)));
  const libraryRows = catalog.filter((e) => match(e.name, tr(e.name), e.description, e.category));
  const mineRows = (mine.list ?? []).filter((d) => match(d.name, d.id));
  // While searching, every group with a match shows; otherwise the chosen one.
  const hits: Record<Section, number> = { chart: chartRows.length, strategy: strategyRows.length, library: libraryRows.length, mine: mineRows.length };
  const show = (s: Section) => (q ? hits[s] > 0 : section === s);

  const add = (entry: CatalogEntry) => {
    const key = `${entry.id}-${Date.now().toString(36)}`;
    onChangeDisplays([...displays, { key, id: entry.id, params: defaultParams(entry) }]);
  };
  const remove = (key: string) => onChangeDisplays(displays.filter((d) => d.key !== key));
  const setParams = (key: string, params: Params) => {
    onChangeDisplays(displays.map((d) => {
      if (d.key !== key) return d;
      const entry = catalogEntry(d.id);
      return entry ? { ...d, params: normalizeParams(entry, params) } : d;
    }));
  };
  const toggleEdit = (id: string) => setEditing((e) => (e === id ? null : id));

  const nav: Array<{ id: Section; label: string; count: number }> = [
    { id: "library", label: "Library", count: catalog.length },
    { id: "mine", label: "My indicators", count: mine.list?.length ?? 0 },
    { id: "chart", label: "On chart", count: displays.length },
    ...(onToggleStrategy ? [{ id: "strategy" as Section, label: "This strategy", count: strategyGroups.length }] : []),
  ];
  const create = onCreateIndicator ? () => { onClose(); onCreateIndicator(); } : null;

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-[rgba(4,6,12,0.28)] px-2 pt-[9vh] sm:px-3" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={tr("Indicators")} onMouseDown={(e) => e.stopPropagation()}
        className="flex h-[min(620px,80vh)] w-full max-w-[640px] flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-[0_16px_40px_rgba(4,6,12,0.16)]">
        <div className="flex h-14 shrink-0 items-center justify-between pl-5 pr-3">
          <h2 className="text-[17px] font-medium text-ink-1">{tr("Indicators")}</h2>
          <button type="button" onClick={onClose} aria-label={tr("Close")} className="grid h-8 w-8 place-items-center rounded text-ink-2 hover:text-ink-1">
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
          </button>
        </div>
        <label className="flex h-11 shrink-0 items-center gap-3 border-y border-line-hair px-5 text-ink-3">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true"><circle cx="7" cy="7" r="5.2" /><path d="M11 11l3.5 3.5" strokeLinecap="round" /></svg>
          <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr("Search")} aria-label={tr("Search indicators")}
            className="min-w-0 flex-1 bg-transparent text-[14px] text-ink-1 outline-none placeholder:text-ink-3 focus-visible:outline-none" />
        </label>
        <div className="flex min-h-0 flex-1">
          <nav aria-label={tr("Indicator groups")} className="hidden w-[168px] shrink-0 flex-col border-r border-line-hair py-2 sm:flex">
            {nav.map((n) => (
              <button key={n.id} type="button" aria-pressed={!q && section === n.id} onClick={() => { setSection(n.id); setQuery(""); setEditing(null); }}
                className={`flex h-9 items-center justify-between px-5 text-left text-[13.5px] ${!q && section === n.id ? "bg-surface-alt text-ink-1" : "text-ink-2 hover:text-ink-1"}`}>
                {tr(n.label)}<span className="text-[12px] tabular-nums text-ink-3">{n.count}</span>
              </button>
            ))}
            {create && (
              <button type="button" onClick={create} className="mt-auto flex h-9 items-center gap-2 px-5 text-left text-[13px] text-accent-ink hover:underline">
                <PlusIcon />{tr("Create indicator")}
              </button>
            )}
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto pb-3">
            {/* Narrow screens: the groups as tabs. */}
            <div className="flex items-center gap-4 border-b border-line-hair px-5 sm:hidden">
              {nav.map((n) => (
                <button key={n.id} type="button" aria-pressed={!q && section === n.id} onClick={() => { setSection(n.id); setQuery(""); setEditing(null); }}
                  className={`-mb-px h-9 whitespace-nowrap border-b text-[13px] ${!q && section === n.id ? "border-ink-1 text-ink-1" : "border-transparent text-ink-3"}`}>
                  {tr(n.label)}
                </button>
              ))}
              {create && <button type="button" onClick={create} aria-label={tr("Create indicator")} className="ml-auto text-accent-ink"><PlusIcon /></button>}
            </div>

            {show("library") && (
              <section>
                <h3 className={header}>{tr(q ? "Library" : "Indicator")}</h3>
                {libraryRows.map((e) => {
                  const count = displays.filter((d) => d.id === e.id).length;
                  return (
                    <button key={e.id} type="button" onClick={() => add(e)} title={tr(e.description)}
                      className="group flex h-9 w-full items-center gap-3 px-5 text-left text-[14px] text-ink-1 hover:bg-surface-alt">
                      <span className="min-w-0 flex-1 truncate">{tr(e.name)}</span>
                      {count > 0 && <span className="text-[12px] tabular-nums text-accent-ink" title={tr("On chart")}>{tr("{n} on chart", { n: count })}</span>}
                      <span className="text-ink-3 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" aria-hidden="true"><PlusIcon /></span>
                    </button>
                  );
                })}
              </section>
            )}

            {show("mine") && (
              <section>
                <h3 className={header}>{tr("My indicators")}</h3>
                {!q && <p className="px-5 pb-1 text-[12.5px] text-ink-3">{tr("Custom indicators you saved. Strategies keep their own copy, so deleting one here never changes a strategy or its backtests.")}</p>}
                {mine.notice && (
                  <div role="status" className="flex items-center gap-2 px-5 py-1.5 text-[12.5px] text-ink-2">
                    <span className="min-w-0 truncate">{mine.notice.text}</span>
                    {mine.notice.undo && <button type="button" className="shrink-0 text-accent-ink hover:underline" onClick={() => void mine.notice?.undo?.()}>{tr("Undo")}</button>}
                  </div>
                )}
                {mine.error && <div role="alert" className="px-5 py-1 text-[12.5px] text-loss">{tr(mine.error)}</div>}
                {mine.list === null ? <Empty>{tr("Loading…")}</Empty>
                  : mineRows.length === 0 ? (
                    <Empty>{q ? tr("No indicator matches “{q}”.", { q: query }) : tr("No custom indicators yet.")}{" "}
                      {create && !q && <button type="button" onClick={create} className="text-accent-ink hover:underline">{tr("Create indicator")}</button>}
                    </Empty>
                  ) : mineRows.map((d) => <MyIndicatorRow key={d.id} def={d} store={mine} tr={tr} />)}
              </section>
            )}

            {show("chart") && (
              <section>
                <h3 className={header}>{tr("On chart")}</h3>
                {!q && <p className="px-5 pb-1 text-[12.5px] text-ink-3">{tr("Shown on every strategy's chart. Never part of a strategy's rules.")}</p>}
                {chartRows.length === 0 ? (
                  <Empty>{tr("Nothing added yet. Pick indicators from the library.")}</Empty>
                ) : chartRows.map((d) => {
                  const entry = catalogEntry(d.id);
                  const t = indicatorTitle(displayName(d), tr);
                  const id = `d:${d.key}`;
                  const editable = !!entry && entry.parameters.length > 0;
                  return (
                    <div key={d.key}>
                      <Row color={displayLayout(d)?.series[0]?.color} name={t.short} values={t.values} title={t.full} open={editing === id}
                        onClick={editable ? () => toggleEdit(id) : undefined}>
                        {editable && <button type="button" onClick={() => toggleEdit(id)} aria-expanded={editing === id} title={tr("Settings")} aria-label={tr("Edit {name}", { name: t.short })} className={iconBtn}><GearIcon /></button>}
                        <button type="button" onClick={() => remove(d.key)} title={tr("Remove")} aria-label={tr("Remove {name}", { name: t.short })} className={`${iconBtn} hover:!text-[var(--red)]`}><CloseIcon /></button>
                      </Row>
                      {editing === id && entry && (
                        <div className="px-5 pb-3 pt-1">
                          <ParamFields schema={entry.parameters} values={d.params} tr={tr} onCommit={(name, value) => setParams(d.key, { ...d.params, [name]: value })} />
                          <div className="mt-2 flex items-center justify-between gap-2 text-[12px] text-ink-3">
                            <span>{tr("Chart only. Changes apply right away and never change a strategy.")}</span>
                            <button type="button" className="shrink-0 text-accent-ink hover:underline" onClick={() => setParams(d.key, defaultParams(entry))}>{tr("Reset")}</button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </section>
            )}

            {show("strategy") && onToggleStrategy && (
              <section>
                <h3 className={header}>{tr("This strategy")}</h3>
                {!q && <p className="px-5 pb-1 text-[12.5px] text-ink-3">{tr("Part of the strategy's rules. Hiding one changes only the chart.")}</p>}
                {strategyRows.length === 0 ? (
                  <Empty>{tr("This strategy uses no chartable indicators.")}</Empty>
                ) : strategyRows.map((g) => {
                  const node = nodeFor(graph, g);
                  const info = node ? nodeParams(node) : null;
                  // The saved strategy wins over the last computed series (renamed or re-tuned since).
                  const t = info ? indicatorTitle(titleOf(info.name, info.values), tr) : indicatorTitle(g.name, tr);
                  const id = `s:${g.nodeId}`;
                  const shown = active.has(g.nodeId);
                  // Compared with the parameters the last backtest recorded; older runs
                  // without that record fall back to the series on the chart.
                  const sinceRun = info ? changedSinceRun(backtested, g.nodeId, info.values) : null;
                  const pending = sinceRun ?? !!(info && g.params && !same(g.params, info.values));
                  const custom = info?.custom ?? (g.category === "custom" || g.nodeId.startsWith("custom:"));
                  const role = roleOf(graph, g.nodeId);
                  const editable = !!(node && onSaveGraph && graph);
                  const note = [role && tr(role), custom && tr("Custom")].filter(Boolean).join(" · ");
                  return (
                    <div key={g.nodeId}>
                      <Row color={g.fields[0]?.color} dim={!shown} name={t.short} values={t.values} title={t.full} open={editing === id}
                        note={<>
                          {note && <span className="hidden sm:inline">{note}</span>}
                          {pending && <span className="text-accent-ink" title={tr("Saved to the strategy. Run a backtest to see the effect.")}>{tr("Not backtested")}</span>}
                        </>}
                        onClick={editable ? () => toggleEdit(id) : undefined}>
                        <button type="button" onClick={() => onToggleStrategy(g.nodeId)} aria-pressed={shown} title={tr(shown ? "Hide on chart" : "Show on chart")}
                          aria-label={tr(shown ? "Hide {name}" : "Show {name}", { name: t.short })} className={iconBtn}><EyeIcon off={!shown} /></button>
                        {editable && <button type="button" onClick={() => toggleEdit(id)} aria-expanded={editing === id} title={tr("Settings")} aria-label={tr("Edit {name}", { name: t.short })} className={iconBtn}><GearIcon /></button>}
                      </Row>
                      {editing === id && node && info && onSaveGraph && graph && (
                        <StrategyEditor key={JSON.stringify(node.data)} node={node} info={info} graph={graph} onSave={onSaveGraph} lockedReason={lockedReason ?? null}
                          tr={tr} onDone={() => setEditing(null)} />
                      )}
                    </div>
                  );
                })}
              </section>
            )}

            {q && !hits.chart && !hits.library && !hits.strategy && !hits.mine && <Empty>{tr("No indicator matches “{q}”.", { q: query })}</Empty>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Edits one strategy indicator and saves it to the strategy (not the backtest). */
function StrategyEditor({ node, info, graph, onSave, lockedReason, tr, onDone }: {
  node: StrategyNode;
  info: ReturnType<typeof nodeParams>;
  graph: StrategyGraph;
  onSave: (graph: StrategyGraph) => Promise<void>;
  lockedReason: string | null;
  tr: Tr;
  onDone: () => void;
}) {
  const [name, setName] = useState(info.name);
  const [values, setValues] = useState<Params>(info.values);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const renamed = node.type === "indicator" && name.trim() !== info.name;
  const changedParams = !same(info.values, values);
  const dirty = renamed || changedParams;

  const nextData = (): Record<string, unknown> => {
    const d = { ...(node.data as Record<string, unknown>) };
    if (node.type === "rsi") return { ...d, period: Number(values.period) };
    return { ...d, params: values, ...(renamed ? { indicatorName: name.trim() || undefined } : {}) };
  };
  const parsed = NodeDataSchemas[node.type as NodeType]?.safeParse(nextData());
  const invalid = Object.values(values).some((v) => typeof v === "number" && !Number.isFinite(v))
    || info.schema.some((p) => { const v = values[p.name]; return typeof v === "number" && ((p.min != null && v < p.min) || (p.max != null && v > p.max)); })
    || (parsed ? !parsed.success : false);

  const save = async () => {
    if (!dirty || invalid || busy || lockedReason) return;
    setBusy(true);
    setMessage(null);
    try {
      const data = nextData();
      for (const k of Object.keys(data)) if (data[k] === undefined) delete data[k];
      await onSave({ nodes: graph.nodes.map((n) => (n.id === node.id ? ({ ...n, data } as StrategyNode) : n)), edges: graph.edges });
      setMessage({ ok: true, text: changedParams ? "Saved. Run a backtest to see the effect." : "Renamed." });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="px-5 pb-3 pt-1">
      <p className="mb-2.5 flex gap-1.5 text-[12px] leading-[1.45] text-ink-2">
        <svg width="13" height="13" viewBox="0 0 16 16" className="mt-[2px] shrink-0 text-accent-ink" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 7v4.2M8 4.6v.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        <span>{tr("Parameters are part of this strategy's rules. Saving changes the strategy; the results shown stay from the last backtest until you run a new one.")}</span>
      </p>
      <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
        {node.type === "indicator" && (
          <label className="flex flex-col gap-1 text-[12px] text-ink-3 sm:col-span-2">
            {tr("Name")}
            <input value={name} maxLength={60} onChange={(e) => { setName(e.target.value); setMessage(null); }} disabled={!!lockedReason} className={inputCls} />
          </label>
        )}
      </div>
      {info.schema.length > 0 ? (
        <div className="mt-2">
          <ParamFields schema={info.schema} values={values} tr={tr} disabled={!!lockedReason} live
            onCommit={(k, v) => {
              setMessage(null);
              const text = typeof info.values[k] === "string" || info.schema.find((s) => s.name === k)?.type === "select";
              setValues((p) => ({ ...p, [k]: text ? v : v.trim() === "" ? Number.NaN : Number(v) }));
            }} />
        </div>
      ) : <div className="mt-2 text-[12px] text-ink-3">{tr("no parameters")}</div>}
      {invalid && <div role="alert" className="mt-1.5 text-[12px] text-loss">{tr("Check the highlighted values.")}</div>}
      {lockedReason && <div className="mt-1.5 text-[12px] text-ink-3">{lockedReason}</div>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className="hl-btn-primary h-8 px-3 text-[12.5px] disabled:opacity-50" disabled={!dirty || busy || invalid || !!lockedReason} onClick={() => void save()}>
          {busy ? tr("Saving…") : tr("Save to strategy")}
        </button>
        <button type="button" className="h-8 px-2 text-[12.5px] text-ink-2 hover:text-ink-1" onClick={onDone}>{tr(message?.ok ? "Done" : "Cancel")}</button>
        {message && <span role="status" className={`min-w-0 text-[12px] ${message.ok ? "text-accent-ink" : "text-loss"}`}>{tr(message.text)}</span>}
      </div>
    </div>
  );
}

/** Parameter inputs, label above value. */
function ParamFields({ schema, values, tr, onCommit, disabled, live }: {
  schema: IndicatorParameterSchema[];
  values: Params;
  tr: Tr;
  onCommit: (name: string, value: string) => void;
  disabled?: boolean;
  /** Report every keystroke (a form with a Save button) instead of on blur. */
  live?: boolean;
}) {
  return (
    <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
      {schema.map((p) => {
        const value = values[p.name] ?? p.default;
        const text = typeof value === "number" && !Number.isFinite(value) ? "" : String(value);
        const bad = typeof value === "number" && (!Number.isFinite(value) || (p.min != null && value < p.min) || (p.max != null && value > p.max));
        const cls = `${inputCls} ${bad ? "!border-[var(--red)]" : ""}`;
        return (
          <label key={p.name} className="flex min-w-0 flex-col gap-1 text-[12px] text-ink-3">
            <span className="truncate" title={tr(p.label)}>{tr(p.label)}</span>
            {p.type === "select" && p.options?.length ? (
              <select value={String(value)} disabled={disabled} onChange={(e) => onCommit(p.name, e.target.value)} className={cls}>
                {p.options.map((o) => <option key={o} value={o}>{tr(o)}</option>)}
              </select>
            ) : p.type === "select" ? (
              <input value={text} disabled={disabled} onChange={(e) => onCommit(p.name, e.target.value)} className={cls} />
            ) : live ? (
              <input type="number" value={text} min={p.min} max={p.max} step={p.type === "integer" ? 1 : "any"} disabled={disabled}
                onChange={(e) => onCommit(p.name, e.target.value)} className={cls} />
            ) : (
              <input key={text} type="number" defaultValue={text} min={p.min} max={p.max} step={p.type === "integer" ? 1 : "any"} disabled={disabled}
                onBlur={(e) => onCommit(p.name, e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                className={cls} />
            )}
          </label>
        );
      })}
    </div>
  );
}

/** A plain list row: swatch, name, quiet values and notes; actions show on hover. */
function Row({ color, name, values, title, note, dim, open, onClick, children }: {
  color?: string; name: string; values: string; title: string; note?: ReactNode; dim?: boolean; open?: boolean; onClick?: () => void; children: ReactNode;
}) {
  return (
    <div className={`group flex h-9 items-center gap-2.5 pl-5 pr-3 hover:bg-surface-alt ${open ? "bg-surface-alt" : ""} ${onClick ? "cursor-pointer" : ""}`} onClick={onClick}>
      <i aria-hidden="true" className="h-0.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color ?? "var(--text-4)", opacity: dim ? 0.35 : 1 }} />
      <span className={`flex min-w-0 flex-1 items-baseline gap-2 ${dim ? "opacity-50" : ""}`} title={title}>
        <span className="truncate text-[14px] text-ink-1">{name}</span>
        {values && <span className="min-w-0 shrink truncate text-[12.5px] tabular-nums text-ink-3">{values}</span>}
      </span>
      {note && <span className="flex shrink-0 items-center gap-2 text-[12px] text-ink-3">{note}</span>}
      <span className={`flex shrink-0 items-center ${open ? "" : "sm:opacity-60 sm:group-hover:opacity-100"}`} onClick={(e) => e.stopPropagation()}>{children}</span>
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="px-5 py-2 text-[13px] text-ink-3">{children}</div>;
}

function PlusIcon() {
  return <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.5v9M1.5 6h9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>;
}

function GearIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" strokeLinecap="round" />
      <circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" />
    </svg>
  );
}

function CloseIcon() {
  return <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" /></svg>;
}

function EyeIcon({ off }: { off?: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden="true">
      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" strokeLinejoin="round" />
      <circle cx="8" cy="8" r="2" />
      {off && <path d="M2.5 13.5l11-11" strokeLinecap="round" />}
    </svg>
  );
}
