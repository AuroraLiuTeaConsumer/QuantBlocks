"use client";

/**
 * Parameter workshop: the strategy's tunable numbers as form controls —
 * indicator parameters, condition thresholds, position sizing and stops —
 * edited in place on the saved graph. Code stays one click away.
 */

import { useMemo, useState, type ReactNode } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { conciseName } from "@/lib/indicators/names";
import { NodeDataSchemas, type NodeType, type StrategyGraph, type StrategyNode } from "@/lib/strategy/graphTypes";

type Data = Record<string, unknown>;

const row = "flex min-h-9 items-center justify-between gap-2.5 rounded-lg border border-line-strong px-2.5 py-1 text-[12.5px] text-ink-3";
const num = "w-[84px] bg-transparent text-right text-ink-1 outline-none";
const sel = "bg-transparent text-right text-ink-1 outline-none";

function Row({ label, hint, children }: { label: ReactNode; hint?: string; children: ReactNode }) {
  return (
    <label className={row} title={hint}>
      <span className="min-w-0 truncate">{label}</span>
      <span className="flex shrink-0 items-center gap-1">{children}</span>
    </label>
  );
}

function fmtParams(p: Record<string, unknown> | undefined) {
  const v = Object.values(p ?? {});
  return v.length ? `(${v.join(", ")})` : "";
}

/** Short name of the series a node produces, e.g. "RSI(14)", "SMA(200)", "close". */
function seriesName(n: StrategyNode | undefined, tr: ReturnType<typeof useUITranslation>): string {
  if (!n) return "?";
  const d = n.data as Data;
  switch (n.type) {
    case "rsi": return `RSI(${d.period ?? 14})`;
    case "indicator": return `${conciseName(String(d.indicatorName ?? d.indicatorId))}${fmtParams(d.params as Record<string, unknown>)}`;
    case "price": return tr(String(d.field ?? "close"));
    case "volume": return tr("volume");
    case "constant": return String(d.value);
    default: return tr(n.type);
  }
}

type Section = "Indicators" | "Entry & exit conditions" | "Position sizing" | "Stops & targets";

export function ParameterWorkshop({
  graph,
  language,
  disabled,
  disabledReason,
  onSave,
  onOpenCode,
  onOpenGraph,
}: {
  graph: StrategyGraph;
  language: string;
  disabled?: boolean;
  disabledReason?: string | null;
  onSave: (graph: StrategyGraph) => Promise<void>;
  onOpenCode: () => void;
  onOpenGraph: () => void;
}) {
  const tr = useUITranslation();
  // Pending edits per node id; the saved graph stays the base.
  const [edits, setEdits] = useState<Record<string, Data>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const baseKey = JSON.stringify(graph.nodes.map((n) => [n.id, n.data]));
  const [seenKey, setSeenKey] = useState(baseKey);
  if (seenKey !== baseKey) { setSeenKey(baseKey); setEdits({}); }

  const byId = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);
  const inputs = (id: string) => graph.edges.filter((e) => e.target === id).map((e) => byId.get(e.source));
  const data = (n: StrategyNode): Data => ({ ...(n.data as Data), ...edits[n.id] });
  const set = (id: string, patch: Data) => { setMessage(null); setEdits((e) => ({ ...e, [id]: { ...e[id], ...patch } })); };
  const numVal = (v: unknown) => (v === undefined || v === null ? "" : String(v));
  const parseNum = (s: string) => (s.trim() === "" ? undefined : Number(s));

  // Validate every edited node with the same schemas the server uses.
  const issues: string[] = [];
  for (const [id, patch] of Object.entries(edits)) {
    const n = byId.get(id);
    if (!n) continue;
    const merged = { ...(n.data as Data), ...patch };
    for (const [k, v] of Object.entries(merged)) if (typeof v === "number" && !Number.isFinite(v)) issues.push(tr("{node}: {field} must be a number", {node:seriesName(n, tr),field:tr(k)}));
    const ok = NodeDataSchemas[n.type as NodeType]?.safeParse(merged);
    if (ok && !ok.success) for (const issue of ok.error.issues) issues.push(tr("{node}: invalid value for {field}", {node:seriesName(n, tr),field:tr(String(issue.path.at(-1) ?? "Parameters"))}));
  }
  const dirty = Object.keys(edits).length > 0;

  const sections = new Map<Section, ReactNode[]>();
  const add = (s: Section, node: ReactNode) => sections.set(s, [...(sections.get(s) ?? []), node]);

  for (const n of graph.nodes) {
    const d = data(n);
    const changed = !!edits[n.id];
    const dot = changed ? <span className="h-1.5 w-1.5 rounded-full bg-[var(--sage-ink)]" aria-label={tr("edited")} /> : null;
    if (n.type === "rsi") {
      add("Indicators", (
        <Row key={n.id} label={<>RSI · {tr("period")} {dot}</>}>
          <input type="number" min={1} step={1} className={num} value={numVal(d.period)} disabled={disabled} onChange={(e) => set(n.id, { period: parseNum(e.target.value) })} />
        </Row>
      ));
    } else if (n.type === "indicator") {
      const params = (d.params ?? {}) as Record<string, number | string>;
      const name = conciseName(String(d.indicatorName ?? d.indicatorId));
      const keys = Object.keys(params);
      if (keys.length === 0) add("Indicators", <Row key={n.id} label={tr(name)}><span className="text-ink-3">{tr("no parameters")}</span></Row>);
      for (const k of keys) {
        const isNum = typeof params[k] === "number";
        add("Indicators", (
          <Row key={`${n.id}:${k}`} label={<>{tr(name)} · {tr(k)} {dot}</>}>
            <input type={isNum ? "number" : "text"} step="any" className={num} value={numVal(params[k])} disabled={disabled}
              onChange={(e) => set(n.id, { params: { ...params, [k]: isNum ? (parseNum(e.target.value) as number) : e.target.value } })} />
          </Row>
        ));
      }
    } else if (n.type === "compare") {
      const [left, right] = inputs(n.id);
      const usedBy = graph.edges.filter((e) => e.source === n.id).map((e) => byId.get(e.target)?.type);
      const lead = usedBy.some((t) => t === "close_position") ? tr("Exit when") : tr("Enter when");
      add("Entry & exit conditions", (
        <Row key={n.id} label={<>{lead} {seriesName(left, tr)} {dot}</>}>
          <select className={sel} value={String(d.op)} disabled={disabled} onChange={(e) => set(n.id, { op: e.target.value })}>
            {[">", "<", ">=", "<=", "=="].map((o) => <option key={o}>{o}</option>)}
          </select>
          {d.rightType === "series"
            ? <span className="text-ink-1">{seriesName(right, tr)}</span>
            : <input type="number" step="any" className={num} value={numVal(d.rightValue)} disabled={disabled} onChange={(e) => set(n.id, { rightValue: parseNum(e.target.value) })} />}
        </Row>
      ));
    } else if (n.type === "cross") {
      const [a, b] = inputs(n.id);
      add("Entry & exit conditions", (
        <Row key={n.id} label={<>{seriesName(a, tr)} {tr("crosses")} {seriesName(b, tr)} {dot}</>}>
          <select className={sel} value={String(d.direction)} disabled={disabled} onChange={(e) => set(n.id, { direction: e.target.value })}>
            <option value="crossUp">{tr("above")}</option>
            <option value="crossDown">{tr("below")}</option>
          </select>
        </Row>
      ));
    } else if (n.type === "constant") {
      add("Entry & exit conditions", (
        <Row key={n.id} label={<>{tr("Constant")} {dot}</>}>
          <input type="number" step="any" className={num} value={numVal(d.value)} disabled={disabled} onChange={(e) => set(n.id, { value: parseNum(e.target.value) })} />
        </Row>
      ));
    } else if (n.type === "price") {
      add("Entry & exit conditions", (
        <Row key={n.id} label={<>{tr("Price field")} {dot}</>}>
          <select className={sel} value={String(d.field ?? "close")} disabled={disabled} onChange={(e) => set(n.id, { field: e.target.value })}>
            {["close", "open", "high", "low"].map((f) => <option key={f} value={f}>{tr(f)}</option>)}
          </select>
        </Row>
      ));
    } else if (n.type === "open_position") {
      const kind = String(d.qtyType ?? "fixed");
      const staged = !!d.stagedExit;
      add("Position sizing", (
        <div key={n.id} className="flex flex-col gap-1.5">
          <Row label={<>{tr("Side")} {dot}</>}>
            <select className={sel} value={String(d.side)} disabled={disabled} onChange={(e) => set(n.id, { side: e.target.value })}>
              <option value="long">{tr("Long")}</option>
              <option value="short">{tr("Short")}</option>
            </select>
          </Row>
          {!staged && (
            <Row label={tr("Size by")}>
              <select className={sel} value={kind} disabled={disabled}
                onChange={(e) => {
                  const next = e.target.value;
                  // Each sizing kind carries only its own fields (schema rule).
                  if (next === "fixed") set(n.id, { qtyType: "fixed", qty: 1, riskBudgetPct: undefined, equityFraction: undefined, allocationUnit: undefined });
                  else if (next === "fullEquity") set(n.id, { qtyType: "fullEquity", qty: undefined, riskBudgetPct: undefined });
                  else set(n.id, { qtyType: "stopRisk", qty: undefined, equityFraction: undefined, allocationUnit: undefined, riskBudgetPct: 1 });
                }}>
                <option value="fixed">{tr("Fixed quantity")}</option>
                <option value="fullEquity">{tr("Share of equity")}</option>
                <option value="stopRisk">{tr("Risk per trade (stop distance)")}</option>
              </select>
            </Row>
          )}
          {kind === "fixed" && !staged && (
            <Row label={tr("Quantity (units)")}>
              <input type="number" min={0} step="any" className={num} value={numVal(d.qty)} disabled={disabled} onChange={(e) => set(n.id, { qty: parseNum(e.target.value) })} />
            </Row>
          )}
          {kind === "fullEquity" && (
            <Row label={tr("Equity used")} hint={tr("Blank uses all available equity")}>
              <input type="number" min={0} max={100} step="any" className={num} placeholder="100"
                value={d.equityFraction == null ? "" : String(Math.round(Number(d.equityFraction) * 10000) / 100)} disabled={disabled}
                onChange={(e) => { const v = parseNum(e.target.value); set(n.id, { equityFraction: v == null ? undefined : v / 100, allocationUnit: undefined }); }} />
              <span className="text-ink-3">%</span>
            </Row>
          )}
          {kind === "stopRisk" && (
            <Row label={tr("Equity risked per trade")}>
              <input type="number" min={0} max={100} step="any" className={num} value={numVal(d.riskBudgetPct)} disabled={disabled} onChange={(e) => set(n.id, { riskBudgetPct: parseNum(e.target.value) })} />
              <span className="text-ink-3">%</span>
            </Row>
          )}
          {staged && <div className="px-1 text-[12px] text-ink-3">{tr("Staged exit sizing is set in code.")}</div>}
        </div>
      ));
    } else if (n.type === "set_risk") {
      if (d.accountPolicy) {
        add("Stops & targets", <Row key={n.id} label={tr("Stop")}><span className="text-ink-1">{tr("Account risk policy (Setup)")}</span></Row>);
        continue;
      }
      add("Stops & targets", (
        <div key={n.id} className="flex flex-col gap-1.5">
          <Row label={<>{tr("Stop loss")} {dot}</>} hint={tr("Price move against the entry. Blank = none.")}>
            <input type="number" min={0} step="any" className={num} placeholder="—" value={numVal(d.slPct)} disabled={disabled} onChange={(e) => set(n.id, { slPct: parseNum(e.target.value) })} />
            <span className="text-ink-3">%</span>
          </Row>
          <Row label={tr("Take profit")} hint={tr("Price move in favour of the entry. Blank = none.")}>
            <input type="number" min={0} step="any" className={num} placeholder="—" value={numVal(d.tpPct)} disabled={disabled} onChange={(e) => set(n.id, { tpPct: parseNum(e.target.value) })} />
            <span className="text-ink-3">%</span>
          </Row>
        </div>
      ));
    }
  }

  const save = async () => {
    if (issues.length || !dirty) return;
    setBusy(true);
    setMessage(null);
    try {
      const nodes = graph.nodes.map((n) => {
        if (!edits[n.id]) return n;
        const merged: Data = { ...(n.data as Data), ...edits[n.id] };
        for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
        return { ...n, data: merged } as StrategyNode;
      });
      await onSave({ nodes, edges: graph.edges });
      setEdits({});
      setMessage({ ok: true, text: tr("Saved. Run a backtest to see the effect.") });
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const order: Section[] = ["Indicators", "Entry & exit conditions", "Position sizing", "Stops & targets"];
  const empty = graph.nodes.length === 0;
  return (
    <div className="flex flex-col gap-3.5">
      {empty ? (
        <div className="text-[12.5px] leading-[1.5] text-ink-2">
          {tr(language === "python"
            ? "This strategy is hand-written Python, so its parameters live in the code."
            : "No rules yet. Describe the strategy in AI or open the graph editor.")}
        </div>
      ) : (
        order.filter((s) => sections.has(s)).map((s) => (
          <fieldset key={s} className="flex flex-col gap-1.5">
            <legend className="pb-1.5 text-[12px] text-ink-3">{tr(s)}</legend>
            {sections.get(s)}
          </fieldset>
        ))
      )}
      {issues.length > 0 && <ul role="alert" className="list-disc pl-4 text-[12px] text-loss">{issues.map((m, i) => <li key={i}>{m}</li>)}</ul>}
      {disabled && disabledReason && <div className="text-[12px] text-ink-3">{disabledReason}</div>}
      {!empty && (
        <div className="flex items-center gap-2">
          <button type="button" className="hl-btn-primary h-8 flex-1 text-[12.5px] disabled:opacity-50" disabled={!dirty || busy || issues.length > 0 || disabled} onClick={() => void save()}>
            {busy ? tr("Saving…") : tr("Save parameters")}
          </button>
          <button type="button" className="hl-btn-outline h-8 px-3 text-[12.5px] disabled:opacity-50" disabled={!dirty || busy} onClick={() => { setEdits({}); setMessage(null); }}>{tr("Reset")}</button>
        </div>
      )}
      {message && <div role="status" className={`text-[12px] ${message.ok ? "text-sage-ink" : "text-loss"}`}>{tr(message.text)}</div>}
      {!empty && language === "python" && <div className="text-[12px] leading-[1.5] text-ink-3">{tr("Saving regenerates the Python source from these rules.")}</div>}
      <div className="flex items-center gap-3 border-t border-line-hair pt-2.5 text-[12px] text-ink-3">
        <span>{tr("Advanced")}</span>
        <button type="button" className="text-[var(--accent)]" onClick={onOpenGraph}>{tr("Graph editor")}</button>
        <button type="button" className="text-[var(--accent)]" onClick={onOpenCode}>{tr("Python code")}</button>
      </div>
    </div>
  );
}
