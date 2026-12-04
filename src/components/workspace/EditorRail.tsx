"use client";

import { useMemo, useState, type ReactNode } from "react";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import type { StrategyGraph } from "@/lib/strategy/graphTypes";
import { validateGraph } from "@/lib/strategy/validator";
import { graphToStrategyDraft } from "@/lib/ai/graph-to-draft";
import type { CustomIndicator } from "@/lib/indicators/custom-schema";
import { TIMEFRAMES } from "@/lib/market-data/types";
import type { BacktestController } from "./useBacktestRun";
import type { PaperController } from "./usePaperSession";
import { KV } from "./ui";
import { ParameterWorkshop } from "./ParameterWorkshop";
import dynamic from "next/dynamic";
// Loaded on demand: only needed once the user presses "Go live".
// The graph preview pulls in the flow-canvas library; load it with the Graph tab.
const GraphPreview = dynamic(() => import("@/components/strategy/StrategyLogicPanel").then((m) => m.GraphPreview), { ssr: false });
const LivePanel = dynamic(() => import("./LivePanel").then((m) => m.LivePanel), { ssr: false });
import { fmtShortDate } from "./format";

export type RailPanel = "strategy" | "indicators" | "setup";
export type EditorMode = "ai" | "params" | "graph";

export function Segmented({ value, onChange, label }: { value: RailPanel; onChange: (v: RailPanel) => void; label: string }) {
  const tr = useUITranslation();
  const items: Array<[RailPanel, string]> = [["strategy", "Strategy"], ["indicators", "Indicators"], ["setup", "Setup"]];
  return (
    <div role="tablist" aria-label={label} className="grid shrink-0 grid-cols-3 gap-2">
      {items.map(([id, l]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          onClick={() => onChange(id)}
          className="h-[34px] rounded-lg border text-[13px] text-ink-1"
          style={{ background: value === id ? "var(--surface)" : "var(--secondary)", borderColor: value === id ? "var(--accent)" : "var(--secondary)" }}
        >
          {tr(l)}
        </button>
      ))}
    </div>
  );
}

export function GraphMode({ graph, language, onOpen }: { graph: StrategyGraph; language: string; onOpen: () => void }) {
  const tr = useUITranslation();
  const validation = useMemo(() => validateGraph(graph), [graph]);
  const draft = useMemo(() => (graph.nodes.length ? graphToStrategyDraft(graph) : null), [graph]);
  const rules: Array<{ kind: string; color: string; text: string }> = [];
  for (const c of draft?.entryConditions ?? []) rules.push({ kind: "Entry", color: "var(--green)", text: c.description });
  for (const c of draft?.exitConditions ?? []) rules.push({ kind: "Exit", color: "var(--text-2)", text: c.description });
  const risk = draft?.riskRules;
  if (risk?.stopLoss?.value != null) rules.push({ kind: "Stop", color: "var(--red)", text: tr("Close if price moves {v}% against the entry.", { v: risk.stopLoss.value }) });
  if (risk?.takeProfit?.value != null) rules.push({ kind: "Target", color: "var(--green)", text: tr("Take profit at {v}% from entry.", { v: risk.takeProfit.value }) });
  const pythonOnly = language === "python" && graph.nodes.length === 0;
  return (
    <div className="flex flex-col gap-2.5">
      <KV
        k={tr("Validation")}
        v={pythonOnly ? tr("Python only · no graph view") : graph.nodes.length === 0 ? tr("Empty graph") : validation.valid ? tr("Valid · {n} nodes · {e} links", { n: graph.nodes.length, e: graph.edges.length }) : tr("{n} issues", { n: validation.errors.length })}
        color={validation.valid && graph.nodes.length ? "var(--green)" : "var(--sage-ink)"}
      />
      {!validation.valid && graph.nodes.length > 0 && (
        <ul className="list-disc pl-4 text-[12px] text-sage-ink">
          {validation.errors.slice(0, 3).map((e, i) => <li key={i}>{e.message}</li>)}
        </ul>
      )}
      {rules.map((r, i) => (
        <div key={i} className="flex items-baseline gap-2.5 text-[12.5px] leading-[1.5]">
          <span className="w-14 shrink-0" style={{ color: r.color }}>{tr(r.kind)}</span>
          <span>{r.text}</span>
        </div>
      ))}
      <div className="h-[150px] overflow-hidden rounded-lg border border-line-hair bg-[#fbfcfc] [background-image:radial-gradient(#dce5e5_1px,transparent_1px)] [background-size:14px_14px]">
        <GraphPreview graph={graph} />
      </div>
      {pythonOnly && <div className="text-[12px] leading-[1.5] text-ink-2">{tr("This strategy is written in Python and cannot be shown as blocks. Edit it in the Python tab.")}</div>}
      <button type="button" onClick={onOpen} className="hl-btn-primary h-9">{tr("Open graph editor")}</button>
    </div>
  );
}

export function PythonMode({ code, language, onOpen }: { code: string; language: string; onOpen: () => void }) {
  const tr = useUITranslation();
  const preview = code.trim() ? code.split("\n").slice(0, 18).join("\n") : "# " + tr("No Python yet. Open the editor to write one.");
  return (
    <div className="flex flex-col gap-2.5">
      <pre className="hl-code max-h-[300px] overflow-auto rounded-lg bg-[#0d171c] p-3 text-[11.5px] leading-[1.65] text-[#d1d9db]">{preview}</pre>
      <div className="text-[12px] leading-[1.5] text-ink-2">
        {tr(language === "python"
          ? "Python is the source for this strategy. The graph view is regenerated when the code only uses supported blocks."
          : "Generated from the graph. Editing here makes Python the source; the graph stays in sync while the code uses supported blocks.")}
      </div>
      <button type="button" onClick={onOpen} className="hl-btn-primary h-9">{tr("Open Python editor")}</button>
    </div>
  );
}

export function IndicatorsPanel({
  bt,
  attached,
  onCreate,
}: {
  bt: BacktestController;
  attached: CustomIndicator[];
  onCreate: () => void;
}) {
  const tr = useUITranslation();
  const groups = bt.indicators?.indicators ?? [];
  return (
    <div className="flex flex-col gap-0.5">
      <div className="py-1 text-[12px] text-ink-3">{tr("On this chart")}</div>
      {groups.length === 0 && <div className="py-1.5 text-[12.5px] text-ink-3">{tr("No indicators in the strategy yet.")}</div>}
      {groups.map((g) => (
        <label key={g.nodeId} className="flex cursor-pointer items-center justify-between border-b border-line-hair py-[7px] text-[12.5px]">
          <span className="flex items-center gap-2">
            <input type="checkbox" checked={bt.activeIndicatorIds.has(g.nodeId)} onChange={() => bt.toggleIndicator(g.nodeId)} className="h-3 w-3 accent-[#22a293]" />
            {g.name}
          </span>
          <span className="text-ink-3">{tr(g.pane === "overlay" ? "overlay" : "own pane")}</span>
        </label>
      ))}
      <div className="pb-1 pt-3 text-[12px] text-ink-3">{tr("Custom indicators ({n})", { n: attached.length })}</div>
      {attached.length === 0 && <div className="py-1.5 text-[12.5px] text-ink-3">{tr("None attached. Built-ins are always available in the graph editor.")}</div>}
      {attached.map((ind) => (
        <div key={ind.id} className="hl-row flex justify-between rounded-md px-1 py-[7px] text-[12.5px]">
          <span>{ind.name}</span>
          <span className="text-ink-3">Python</span>
        </div>
      ))}
      <button type="button" onClick={onCreate} className="hl-btn-primary mt-2.5 h-9">{tr("Create indicator")}</button>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex h-9 items-center justify-between gap-2.5 rounded-lg border border-line-strong px-2.5 text-[12.5px] text-ink-3">
      {label}
      {children}
    </label>
  );
}

const fieldInput = "w-[150px] bg-transparent text-right text-ink-1 outline-none";

export function SetupPanel({
  bt,
  instrument,
  timeframe,
  timeframeLocked,
  onTimeframe,
  accountRules,
}: {
  bt: BacktestController;
  instrument: string;
  timeframe: string;
  timeframeLocked: string | null;
  onTimeframe: (tf: string) => void;
  /** Account risk controls (leverage, loss budget, drawdown halt, account conditions). */
  accountRules?: ReactNode;
}) {
  const tr = useUITranslation();
  const groups: Array<[string, ReactNode]> = [
    [
      "Market",
      <>
        <Field label={tr("Instrument")}><span className="text-ink-1">{instrument}</span></Field>
        <Field label={tr("Strategy timeframe")}>
          <select value={timeframe} disabled={!!timeframeLocked} title={timeframeLocked ?? undefined} onChange={(e) => onTimeframe(e.target.value)} className={fieldInput}>
            {TIMEFRAMES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </Field>
      </>,
    ],
    [
      "Backtest period",
      <>
        <Field label={tr("From")}><input type="date" value={bt.fromDate} onChange={(e) => bt.setFromDate(e.target.value)} className={fieldInput} /></Field>
        <Field label={tr("To")}><input type="date" value={bt.toDate} onChange={(e) => bt.setToDate(e.target.value)} className={fieldInput} /></Field>
      </>,
    ],
    [
      "Validation",
      <>
        <Field label={tr("Out-of-sample hold-out")}>
          <select value={String(Math.round((1 - bt.trainFraction) * 100))} onChange={(e) => bt.setTrainFraction(1 - Number(e.target.value) / 100)} className={fieldInput}>
            {[20, 30, 40, 50].map((p) => <option key={p} value={p}>{tr("Last {p}%", { p })}</option>)}
          </select>
        </Field>
        <Field label={tr("Fit parameters on")}><span className="text-ink-1">{tr("In-sample only")}</span></Field>
      </>,
    ],
    [
      "Capital & costs",
      <>
        <Field label={tr("Starting capital")}>
          <span className="flex items-center gap-1">
            <span className="text-ink-3">$</span>
            <input inputMode="decimal" value={bt.initialCapitalInput} onChange={(e) => bt.setInitialCapital(e.target.value)} className="w-[110px] bg-transparent text-right text-ink-1 outline-none" aria-label={tr("Starting capital in USD")} />
          </span>
        </Field>
        <Field label={tr("Fees (per side)")}>
          <span className="flex items-center gap-1">
            <input inputMode="decimal" value={bt.feeBpsInput} onChange={(e) => bt.setFeeBps(e.target.value)} className="w-[110px] bg-transparent text-right text-ink-1 outline-none" aria-label={tr("Fees in basis points")} />
            <span className="text-ink-3">{tr("bps")}</span>
          </span>
        </Field>
        <Field label={tr("Slippage (per side)")}>
          <span className="flex items-center gap-1">
            <input inputMode="decimal" value={bt.slippageBps} onChange={(e) => bt.setSlippageBps(e.target.value)} className="w-[110px] bg-transparent text-right text-ink-1 outline-none" aria-label={tr("Slippage in basis points")} />
            <span className="text-ink-3">{tr("bps")}</span>
          </span>
        </Field>
      </>,
    ],
  ];
  if (accountRules) groups.push(["Account risk", accountRules]);
  return (
    <div className="flex flex-col gap-3.5">
      {groups.map(([title, body]) => (
        <fieldset key={title} className="flex flex-col gap-1.5">
          <legend className="pb-1.5 text-[12px] text-ink-3">{tr(title)}</legend>
          {body}
        </fieldset>
      ))}
      {timeframeLocked && <div className="text-[12px] text-ink-3">{timeframeLocked}</div>}
      {bt.settingsInvalid && <div role="alert" className="text-[12px] text-loss">{bt.settingsInvalid}</div>}
      <div className="flex justify-between text-[12px] leading-[1.5] text-ink-3">
        <span>{tr("Changes apply to the next backtest run.")}</span>
        <span className={bt.settingsStatus === "error" ? "text-loss" : undefined} title={bt.settingsError ?? undefined}>
          {bt.settingsStatus === "saving" ? tr("Saving…") : bt.settingsStatus === "saved" ? tr("Saved") : bt.settingsStatus === "error" ? tr("Not saved") : ""}
        </span>
      </div>
    </div>
  );
}

export function RunBlock({ bt, paper, onShowPaper, onShowLive, feeBps }: { bt: BacktestController; paper: PaperController; onShowPaper: () => void; onShowLive: () => void; feeBps: number }) {
  const { lang } = useLang();
  const tr = useUITranslation();
  const bars = bt.dataSourceLabel?.match(/(\d[\d,]*)\s+bars/i)?.[1];
  const coverage = bt.dataSourceLabel?.match(/(\d+(?:\.\d+)?)%\s+coverage/i)?.[1];
  const lastRun =
    bt.status === "running" ? tr("Running…") : bt.status === "error" ? tr("Failed") : bt.metrics ? tr("Completed · {d}", { d: fmtShortDate(bt.runStartedAt ?? new Date().toISOString(), lang) }) : tr("Not run yet");
  const paperState = paper.isRunning
    ? tr("Replaying since {d}", { d: fmtShortDate(paper.session?.startedAt, lang) })
    : paper.status === "stopped"
      ? tr("Stopped")
      : tr("Not started");
  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-line-hair pt-3">
      <button type="button" onClick={() => void bt.run()} disabled={!bt.canRun} className="hl-btn-primary h-10 text-[13.5px]">
        {bt.status === "running" ? tr("Running backtest…") : tr("Run backtest")}
      </button>
      <div className="grid grid-cols-2 gap-2">
        {paper.isRunning ? (
          <button type="button" onClick={onShowPaper} className="hl-btn-sage flex h-9 items-center justify-center gap-1.5 text-[12.5px]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#145f56]" />
            {tr("Paper running")}
          </button>
        ) : (
          <button type="button" onClick={() => { onShowPaper(); void paper.start(); }} disabled={!paper.canStart} className="hl-btn-sage h-9 text-[12.5px] disabled:opacity-50">
            {tr(paper.loading ? "Starting…" : "Start paper")}
          </button>
        )}
        <button type="button" onClick={onShowLive} title={tr("Trade this strategy on an exchange")} className="hl-btn-outline h-9 text-[12.5px]">
          {tr("Go live")}
        </button>
      </div>
      {(bt.error || paper.error) && <div className="text-[12px] text-loss">{tr(bt.error ?? paper.error ?? "")}</div>}
      <div className="flex flex-col pt-1">
        <KV k={tr("Last backtest")} v={lastRun} tip={tr("Most recent run")} color={bt.status === "error" ? "var(--red)" : undefined} />
        <KV k={tr("Out-of-sample hold-out")} v={tr("Last {p}% · by time", { p: Math.round((1 - bt.trainFraction) * 100) })} tip={tr("Never used for fitting")} />
        {(bars || coverage) && <KV k={tr("Bars used")} v={[bars, coverage ? `${coverage}%` : null].filter(Boolean).join(" · ")} tip={tr("Stored candles in the run")} />}
        <KV k={tr("Fees / slippage")} v={`${bt.runCosts?.feeBps ?? feeBps} / ${bt.runCosts?.slippageBps ?? (Number(bt.slippageBps) || 0)} bps`} tip={tr("Applied to every fill")} />
        <KV k={tr("Paper session")} v={paperState} tip={tr("Stored candles, not a live feed")} color={paper.isRunning ? "var(--sage-ink)" : undefined} />
      </div>
    </div>
  );
}

export function EditorRail(props: {
  strategyId: string;
  panel: RailPanel;
  onPanel: (p: RailPanel) => void;
  mode: EditorMode;
  onMode: (m: EditorMode) => void;
  language: string;
  ai: ReactNode;
  graph: StrategyGraph;
  pythonCode: string;
  onOpenGraph: () => void;
  onOpenPython: () => void;
  onSaveGraph: (graph: StrategyGraph) => Promise<void>;
  paramsLocked: string | null;
  bt: BacktestController;
  paper: PaperController;
  attached: CustomIndicator[];
  onCreateIndicator: () => void;
  instrument: string;
  timeframe: string;
  timeframeLocked: string | null;
  onTimeframe: (tf: string) => void;
  accountRules?: ReactNode;
  onShowPaper: () => void;
}) {
  const tr = useUITranslation();
  const modes: Array<[EditorMode, string]> = [["ai", "AI"], ["params", "Parameters"], ["graph", "Graph"]];
  const [liveOpen, setLiveOpen] = useState(false);
  return (
    <aside aria-label={tr("Strategy editor")} className="hl-panel flex min-h-0 w-full flex-col gap-3 p-3 lg:w-[360px] lg:shrink-0 xl:w-[380px]">
      <Segmented value={props.panel} onChange={props.onPanel} label={tr("Panel")} />
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
        {props.panel === "strategy" && (
          <>
            <div role="tablist" aria-label={tr("Edit strategy with")} className="flex shrink-0 border-b border-line-hair">
              {modes.map(([id, l]) => (
                <button key={id} type="button" role="tab" aria-selected={props.mode === id} onClick={() => props.onMode(id)} className="hl-tab h-[34px] flex-1">
                  {tr(l)}
                </button>
              ))}
            </div>
            <div className="flex shrink-0 justify-between text-[12px]">
              <span className="text-ink-3">{tr("Same strategy, three editors")}</span>
              <span className="text-ink-2">{tr("Last edited in {l}", { l: props.language === "python" ? "Python" : tr("Graph") })}</span>
            </div>
            <div className={props.mode === "ai" ? "flex min-h-[320px] flex-1 flex-col" : "hidden"}>{props.ai}</div>
            {props.mode === "graph" && <GraphMode graph={props.graph} language={props.language} onOpen={props.onOpenGraph} />}
            {props.mode === "params" && (
              <ParameterWorkshop graph={props.graph} language={props.language} disabled={!!props.paramsLocked} disabledReason={props.paramsLocked}
                onSave={props.onSaveGraph} onOpenCode={props.onOpenPython} onOpenGraph={props.onOpenGraph} />
            )}
          </>
        )}
        {props.panel === "indicators" && <IndicatorsPanel bt={props.bt} attached={props.attached} onCreate={props.onCreateIndicator} />}
        {props.panel === "setup" && (
          <SetupPanel
            bt={props.bt}
            instrument={props.instrument}
            timeframe={props.timeframe}
            timeframeLocked={props.timeframeLocked}
            onTimeframe={props.onTimeframe}
            accountRules={props.accountRules}
          />
        )}
      </div>
      <RunBlock bt={props.bt} paper={props.paper} onShowPaper={props.onShowPaper} onShowLive={() => setLiveOpen(true)} feeBps={props.bt.feeBps} />
      {liveOpen && (
        <LiveDrawer title={tr("Go live · {m}", { m: props.instrument })} onClose={() => setLiveOpen(false)}>
          <LivePanel strategyId={props.strategyId} instrument={props.instrument} language={props.language} />
        </LiveDrawer>
      )}
    </aside>
  );
}

/** Right-hand drawer for the live-trading flow, opened by "Go live". */
export function LiveDrawer({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const tr = useUITranslation();
  return (
    <div className="fixed inset-0 z-[60] flex justify-end bg-[rgba(4,6,12,0.28)]" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={(e) => { if (e.key === "Escape") onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={title} className="flex h-full w-full max-w-[420px] flex-col bg-surface shadow-[-8px_0_24px_rgba(4,6,12,0.12)]">
        <div className="flex h-[52px] shrink-0 items-center justify-between border-b border-line-hair px-4">
          <span className="text-[14px] text-ink-1">{title}</span>
          <button type="button" autoFocus onClick={onClose} aria-label={tr("Close")} className="h-8 w-8 rounded-lg text-[18px] text-ink-3 hover:bg-surface-alt">×</button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
      </div>
    </div>
  );
}
