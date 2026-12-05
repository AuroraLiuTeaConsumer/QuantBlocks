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

type Tr = ReturnType<typeof useUITranslation>;
type Filter = "all" | "chart" | "strategy" | "library";
type Params = Record<string, number | string>;

const CATEGORY_LABEL: Record<CatalogEntry["category"], string> = {
  trend: "Trend", momentum: "Momentum", volatility: "Volatility", volume: "Volume", other: "Other",
};

const iconBtn = "grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-surface hover:text-ink-1";
const field = "flex min-h-8 items-center justify-between gap-2.5 rounded-lg border border-line-strong bg-surface px-2.5 text-[12.5px] text-ink-3 focus-within:border-[var(--accent-line)]";
const fieldInput = "w-[84px] bg-transparent text-right tabular-nums text-ink-1 outline-none";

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

/**
 * Indicators panel. Two kinds of indicator, kept visibly apart:
 * chart indicators (computed from the candles, shared by every strategy,
 * never part of a strategy) and the strategy's own indicators, which are
 * part of its rules — editing those saves the strategy the same way the
 * parameter workshop does and leaves the last backtest as it was.
 */
export function IndicatorsDialog({
  open, onClose, displays, onChangeDisplays, strategy, active, onToggleStrategy, graph, onSaveGraph, lockedReason,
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
}) {
  const tr = useUITranslation();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [editing, setEditing] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const catalog = useMemo(() => displayCatalog(), []);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // Reset only when the panel opens, not on every parent render.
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
  const libraryRows = catalog.filter((e) => match(e.name, tr(e.name), e.description, e.category, tr(CATEGORY_LABEL[e.category])));
  const shows = (f: Exclude<Filter, "all">) => filter === "all" || filter === f;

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

  const filters: Array<[Filter, string, number | null]> = [
    ["all", "All", null],
    ["chart", "On chart", displays.length],
    ...(onToggleStrategy ? [["strategy", "Strategy", strategyGroups.length] as [Filter, string, number]] : []),
    ["library", "Built-in", null],
  ];
  const nothing = (!shows("chart") || !chartRows.length) && (!shows("strategy") || !strategyRows.length) && (!shows("library") || !libraryRows.length);

  return (
    <div className="fixed inset-0 z-[80] flex items-start justify-center bg-[rgba(4,6,12,0.32)] px-2 pt-[8vh] sm:px-3" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={tr("Indicators")} onMouseDown={(e) => e.stopPropagation()}
        className="flex max-h-[80vh] w-full max-w-[560px] flex-col overflow-hidden rounded-lg border border-line bg-surface text-[12.5px] shadow-[0_12px_32px_rgba(4,6,12,0.16)]">
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-line-hair pl-3.5 pr-2">
          <h2 className="text-[14px] font-medium text-ink-1">{tr("Indicators")}</h2>
          <button type="button" onClick={onClose} aria-label={tr("Close")} className="grid h-7 w-7 place-items-center rounded-md text-ink-2 hover:bg-surface-alt hover:text-ink-1">
            <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          </button>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line-hair p-2.5">
          <label className="flex h-8 min-w-[180px] flex-1 items-center gap-2 rounded-lg border border-line-strong px-2.5 text-ink-3 focus-within:border-[var(--accent-line)]">
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="7" cy="7" r="5" /><path d="M11 11l3.5 3.5" /></svg>
            <input ref={search} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr("Search indicators")} aria-label={tr("Search indicators")}
              className="min-w-0 flex-1 bg-transparent text-ink-1 outline-none placeholder:text-ink-3" />
          </label>
          <div role="group" aria-label={tr("Show")} className="flex rounded-lg bg-surface-alt p-[3px]">
            {filters.map(([id, label, count]) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
                className={`h-[26px] whitespace-nowrap rounded-[6px] px-2 text-[12px] ${filter === id ? "bg-surface text-ink-1 shadow-[0_1px_2px_rgba(4,6,12,0.08)]" : "text-ink-2 hover:text-ink-1"}`}>
                {tr(label)}{count != null && count > 0 && <span className="ml-1 tabular-nums text-ink-3">{count}</span>}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-[160px] flex-1 overflow-y-auto">
          {shows("chart") && (!q || chartRows.length > 0) && (
            <Section title="On chart" hint="Shown on every strategy's chart. Never part of a strategy's rules.">
              {chartRows.length === 0 ? (
                <Empty>{tr("Nothing added yet. Add one from Built-in below.")}</Empty>
              ) : chartRows.map((d) => {
                const entry = catalogEntry(d.id);
                const t = indicatorTitle(displayName(d), tr);
                const id = `d:${d.key}`;
                const color = displayLayout(d)?.series[0]?.color;
                const editable = !!entry && entry.parameters.length > 0;
                return (
                  <Item key={d.key} open={editing === id}>
                    <Row color={color} name={t.short} values={t.values} title={t.full} onClick={editable ? () => toggleEdit(id) : undefined}>
                      {editable && (
                        <button type="button" onClick={() => toggleEdit(id)} aria-expanded={editing === id} title={tr("Edit")} aria-label={tr("Edit {name}", { name: t.short })} className={iconBtn}><GearIcon /></button>
                      )}
                      <button type="button" onClick={() => remove(d.key)} title={tr("Remove")} aria-label={tr("Remove {name}", { name: t.short })} className={`${iconBtn} hover:!text-[var(--red)]`}><CloseIcon /></button>
                    </Row>
                    {editing === id && entry && (
                      <div className="px-3.5 pb-3 pt-0.5">
                        <ParamFields schema={entry.parameters} values={d.params} tr={tr} onCommit={(name, value) => setParams(d.key, { ...d.params, [name]: value })} />
                        <div className="mt-2 flex items-center justify-between gap-2 text-[12px] text-ink-3">
                          <span>{tr("Chart only. Changes apply right away and never change a strategy.")}</span>
                          <button type="button" className="shrink-0 text-accent-ink hover:underline" onClick={() => setParams(d.key, defaultParams(entry))}>{tr("Reset")}</button>
                        </div>
                      </div>
                    )}
                  </Item>
                );
              })}
            </Section>
          )}

          {shows("strategy") && onToggleStrategy && (!q || strategyRows.length > 0) && (
            <Section title="Used by this strategy" hint="Part of the strategy's rules. Hiding one changes only the chart.">
              {strategyRows.length === 0 ? (
                <Empty>{tr("This strategy uses no chartable indicators.")}</Empty>
              ) : strategyRows.map((g) => {
                const node = nodeFor(graph, g);
                const info = node ? nodeParams(node) : null;
                // The saved strategy wins over the last computed series (renamed or re-tuned since).
                const t = info
                  ? indicatorTitle(Object.keys(info.values).length ? `${info.name} (${Object.entries(info.values).map(([k, v]) => `${k} ${v}`).join(", ")})` : info.name, tr)
                  : indicatorTitle(g.name, tr);
                const role = roleOf(graph, g.nodeId);
                const id = `s:${g.nodeId}`;
                const shown = active.has(g.nodeId);
                const pending = !!(info && g.params && !same(g.params, info.values));
                const custom = info?.custom ?? (g.category === "custom" || g.nodeId.startsWith("custom:"));
                const editable = !!(node && onSaveGraph && graph);
                return (
                  <Item key={g.nodeId} open={editing === id}>
                    <Row color={g.fields[0]?.color} dim={!shown} name={t.short} values={t.values} title={t.full}
                      tags={<>
                        {role && <Tag>{tr(role)}</Tag>}
                        {custom && <Tag className="hidden sm:inline">{tr("Custom")}</Tag>}
                        {pending && <Tag tone="accent" title={tr("Saved to the strategy. Run a backtest to see it on the chart.")}>{tr("Not backtested")}</Tag>}
                      </>}
                      onClick={editable ? () => toggleEdit(id) : undefined}>
                      <button type="button" onClick={() => onToggleStrategy(g.nodeId)} aria-pressed={shown} title={tr(shown ? "Hide on chart" : "Show on chart")}
                        aria-label={tr(shown ? "Hide {name}" : "Show {name}", { name: t.short })} className={iconBtn}><EyeIcon off={!shown} /></button>
                      {editable && (
                        <button type="button" onClick={() => toggleEdit(id)} aria-expanded={editing === id} title={tr("Edit")} aria-label={tr("Edit {name}", { name: t.short })} className={iconBtn}><GearIcon /></button>
                      )}
                    </Row>
                    {editing === id && node && info && onSaveGraph && graph && (
                      <StrategyEditor key={JSON.stringify(node.data)} node={node} info={info} graph={graph} onSave={onSaveGraph} lockedReason={lockedReason ?? null}
                        tr={tr} onDone={() => setEditing(null)} />
                    )}
                  </Item>
                );
              })}
            </Section>
          )}

          {shows("library") && (!q || libraryRows.length > 0) && (
            <Section title="Built-in" hint="Add any number to the chart, each with its own settings.">
              {libraryRows.map((e) => {
                const count = displays.filter((d) => d.id === e.id).length;
                return (
                  <div key={e.id} className="group flex h-9 items-center gap-2.5 pl-3.5 pr-2 hover:bg-surface-alt" title={tr(e.description)}>
                    <span className="min-w-0 flex-1 truncate text-ink-1">{tr(e.name)}</span>
                    <span className="hidden shrink-0 text-[11.5px] text-ink-3 sm:inline">{tr(CATEGORY_LABEL[e.category])} · {tr(e.pane === "overlay" ? "On price" : "Own pane")}</span>
                    {count > 0 && <span className="shrink-0 rounded bg-accent-bg px-1.5 text-[11px] leading-[18px] tabular-nums text-accent-ink" title={tr("On chart")}>{count}</span>}
                    <button type="button" onClick={() => add(e)} aria-label={tr("Add {name}", { name: tr(e.name) })}
                      className="flex h-6 shrink-0 items-center gap-1 rounded-md border border-line-strong bg-surface px-2 text-[12px] text-ink-2 hover:border-[var(--accent-line)] hover:text-accent-ink">
                      <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true"><path d="M5 1v8M1 5h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
                      {tr("Add")}
                    </button>
                  </div>
                );
              })}
            </Section>
          )}

          {nothing && q && <Empty>{tr("No indicator matches “{q}”.", { q: query })}</Empty>}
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
    <div className="px-3.5 pb-3 pt-0.5">
      <div className="mb-2 flex gap-2 rounded-lg border border-accent-border bg-accent-bg px-2.5 py-2 text-[12px] leading-[1.45] text-ink-2">
        <svg width="13" height="13" viewBox="0 0 16 16" className="mt-[2px] shrink-0 text-accent-ink" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M8 7v4.2M8 4.6v.1" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        <span>{tr("Parameters are part of this strategy's rules. Saving changes the strategy; the results shown stay from the last backtest until you run a new one.")}</span>
      </div>
      {node.type === "indicator" && (
        <label className={`${field} mb-1.5`}>
          <span className="shrink-0">{tr("Name")}</span>
          <input value={name} maxLength={60} onChange={(e) => { setName(e.target.value); setMessage(null); }} disabled={!!lockedReason}
            className="min-w-0 flex-1 bg-transparent text-right text-ink-1 outline-none" />
        </label>
      )}
      {info.schema.length > 0 ? (
        <ParamFields schema={info.schema} values={values} tr={tr} disabled={!!lockedReason} live
          onCommit={(k, v) => {
            setMessage(null);
            const text = typeof info.values[k] === "string" || info.schema.find((s) => s.name === k)?.type === "select";
            setValues((p) => ({ ...p, [k]: text ? v : v.trim() === "" ? Number.NaN : Number(v) }));
          }} />
      ) : <div className="text-[12px] text-ink-3">{tr("no parameters")}</div>}
      {invalid && <div role="alert" className="mt-1.5 text-[12px] text-loss">{tr("Check the highlighted values.")}</div>}
      {lockedReason && <div className="mt-1.5 text-[12px] text-ink-3">{lockedReason}</div>}
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <button type="button" className="hl-btn-primary h-8 px-3 text-[12.5px] disabled:opacity-50" disabled={!dirty || busy || invalid || !!lockedReason} onClick={() => void save()}>
          {busy ? tr("Saving…") : tr("Save to strategy")}
        </button>
        <button type="button" className="hl-btn-outline h-8 px-3 text-[12.5px]" onClick={onDone}>{tr(message?.ok ? "Done" : "Cancel")}</button>
        {message && <span role="status" className={`min-w-0 text-[12px] ${message.ok ? "text-accent-ink" : "text-loss"}`}>{tr(message.text)}</span>}
      </div>
    </div>
  );
}

/** Parameter inputs as label-left / value-right rows, like the parameter workshop. */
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
    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
      {schema.map((p) => {
        const value = values[p.name] ?? p.default;
        const text = typeof value === "number" && !Number.isFinite(value) ? "" : String(value);
        const bad = typeof value === "number" && (!Number.isFinite(value) || (p.min != null && value < p.min) || (p.max != null && value > p.max));
        return (
          <label key={p.name} className={`${field} ${bad ? "!border-[var(--red)]" : ""}`}>
            <span className="min-w-0 truncate" title={tr(p.label)}>{tr(p.label)}</span>
            {p.type === "select" && p.options?.length ? (
              <select value={String(value)} disabled={disabled} onChange={(e) => onCommit(p.name, e.target.value)} className="bg-transparent text-right text-ink-1 outline-none">
                {p.options.map((o) => <option key={o} value={o}>{tr(o)}</option>)}
              </select>
            ) : p.type === "select" ? (
              <input value={text} disabled={disabled} onChange={(e) => onCommit(p.name, e.target.value)} className={fieldInput} />
            ) : live ? (
              <input type="number" value={text} min={p.min} max={p.max} step={p.type === "integer" ? 1 : "any"} disabled={disabled}
                onChange={(e) => onCommit(p.name, e.target.value)} className={fieldInput} />
            ) : (
              <input key={text} type="number" defaultValue={text} min={p.min} max={p.max} step={p.type === "integer" ? 1 : "any"} disabled={disabled}
                onBlur={(e) => onCommit(p.name, e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                className={fieldInput} />
            )}
          </label>
        );
      })}
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  const tr = useUITranslation();
  return (
    <section className="border-b border-line-hair last:border-b-0">
      <h3 className="sticky top-0 z-[1] flex h-8 items-end gap-2 bg-surface px-3.5 pb-1 text-[11.5px] text-ink-3">
        <span className="shrink-0 font-medium text-ink-2">{tr(title)}</span>
        <span className="hidden min-w-0 truncate sm:inline">{tr(hint)}</span>
      </h3>
      <div className="pb-1.5">{children}</div>
    </section>
  );
}

function Item({ open, children }: { open: boolean; children: ReactNode }) {
  return <div className={open ? "bg-surface-alt" : undefined}>{children}</div>;
}

function Row({ color, name, values, title, tags, dim, onClick, children }: {
  color?: string; name: string; values: string; title: string; tags?: ReactNode; dim?: boolean; onClick?: () => void; children: ReactNode;
}) {
  return (
    <div className={`group flex h-9 items-center gap-2 pl-3.5 pr-2 hover:bg-surface-alt ${onClick ? "cursor-pointer" : ""}`} onClick={onClick}>
      <i aria-hidden="true" className="h-0.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: color ?? "var(--text-4)", opacity: dim ? 0.35 : 1 }} />
      <span className={`flex min-w-0 flex-1 items-baseline gap-1.5 ${dim ? "opacity-55" : ""}`} title={title}>
        <span className="truncate text-ink-1">{name}</span>
        {values && <span className={`min-w-0 shrink truncate text-[12px] tabular-nums text-ink-3 ${tags ? "hidden sm:inline" : ""}`}>{values}</span>}
      </span>
      {tags && <span className="flex shrink-0 items-center gap-1">{tags}</span>}
      <span className="flex shrink-0 items-center" onClick={(e) => e.stopPropagation()}>{children}</span>
    </div>
  );
}

function Tag({ children, tone, title, className = "" }: { children: ReactNode; tone?: "accent"; title?: string; className?: string }) {
  return (
    <span title={title} className={`${className} whitespace-nowrap rounded px-1.5 text-[11px] leading-[18px] ${tone === "accent" ? "bg-accent-bg text-accent-ink" : "bg-surface-alt text-ink-3 group-hover:bg-surface"}`}>
      {children}
    </span>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="px-3.5 py-2.5 text-[12.5px] text-ink-3">{children}</div>;
}

function GearIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6" strokeLinecap="round" />
      <circle cx="10" cy="4.5" r="1.5" /><circle cx="6" cy="11.5" r="1.5" />
    </svg>
  );
}

function CloseIcon() {
  return <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>;
}

function EyeIcon({ off }: { off?: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
      <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z" strokeLinejoin="round" />
      <circle cx="8" cy="8" r="2" />
      {off && <path d="M2.5 13.5l11-11" strokeLinecap="round" />}
    </svg>
  );
}
