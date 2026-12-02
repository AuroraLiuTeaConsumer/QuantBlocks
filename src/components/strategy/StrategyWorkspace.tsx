"use client";

import { useT } from "@/lib/i18n/I18nProvider";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { IndicatorLibrary } from "./IndicatorLibrary";
import { ResearchChart } from "./ResearchChart";
import { customIndicatorsSchema } from "@/lib/indicators/custom-schema";
import { CrossMarketWorkspace } from "../cross-market/CrossMarketWorkspace";
import { ExecutionTabs } from "./ExecutionTabs";
import { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AiBuilderPanel } from "./AiBuilderPanel";
import { StrategyLogicPanel } from "./StrategyLogicPanel";
import dynamic from "next/dynamic";
const GraphEditorOverlay=dynamic(()=>import("./GraphEditorOverlay").then(m=>m.GraphEditorOverlay),{ssr:false});
import { graphToPython, pythonToGraph } from "@/lib/strategy/python-source";
import { PythonEditorOverlay } from "./PythonEditorOverlay";
import { BacktestPanel } from "./BacktestPanel";
import { PaperTradingPanel } from "./PaperTradingPanel";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { StrategyGraphSchema } from "@/lib/strategy/graphTypes";
import type { StrategyGraph, StrategyNode, StrategyEdge } from "@/lib/strategy/graphTypes";
import { TIMEFRAMES } from "@/lib/market-data/types";

type BottomTab = "backtest" | "paper";

export type StrategyWorkspaceStrategy = {
  id: string;
  name: string;
  description: string | null;
  instrument: string;
  timeframe: string;
  nodes: unknown;
  edges: unknown;
  language: string;
  pythonCode: string | null;
  customIndicators?: unknown;
  crossMarketKind?: string | null;
  params?: unknown;
  universe?: unknown;
  latestBacktest?: unknown;
};

const emptyGraph: StrategyGraph = { nodes: [], edges: [] };

function parseStrategyGraph(strategy: StrategyWorkspaceStrategy): StrategyGraph {
  if(strategy.language==="python" && !strategy.pythonCode?.includes("build_strategy"))return emptyGraph;
  const parsed = StrategyGraphSchema.safeParse({
    nodes: strategy.nodes,
    edges: strategy.edges,
  });
  return parsed.success ? parsed.data : emptyGraph;
}

function SaveStatus({
  status,
}: {
  status: "idle" | "saving" | "saved" | "error";
}) {
  const tr = useUITranslation();
  if (status === "idle") return null;
  const map = {
    saving: { color: "var(--amber)", label: "Saving…" },
    saved: { color: "var(--green)", label: "Saved" },
    error: { color: "var(--red)", label: "Save failed" },
  };
  const s = map[status];
  return (
    <span
      className="flex items-center gap-1.5 text-[11px] font-medium"
      style={{ color: s.color }}
    >
      <span
        className="block h-1.5 w-1.5 rounded-full"
        style={{ background: s.color }}
      />
      {tr(s.label)}
    </span>
  );
}

function TimeframeStrip({
  value,
  disabled,
  paperSessionBusy,
  onChange,
}: {
  value: string;
  disabled: boolean;
  paperSessionBusy: boolean;
  onChange: (timeframe: string) => void;
}) {
  const tr = useUITranslation();
  const disabledReason = paperSessionBusy
    ? "Stop the paper session to change timeframe."
    : "Saving timeframe…";

  return (
    <div
      className="flex min-w-0 items-center gap-1.5"
      title={disabled ? tr(disabledReason) : tr("Strategy execution timeframe")}
    >
      <span className="hidden shrink-0 items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-3 lg:flex">
        <svg
          width="12"
          height="12"
          viewBox="0 0 12 12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <circle cx="6" cy="6" r="4.5" />
          <path d="M6 3.5V6l1.75 1" />
        </svg>
        {tr("Strategy TF")}
      </span>
      <div className="min-w-0 overflow-x-auto">
        <div
          role="group"
          aria-label={tr("Strategy execution timeframe")}
          aria-busy={disabled && !paperSessionBusy}
          className="flex w-max items-center gap-0.5 rounded-md border border-line bg-surface-alt p-0.5"
        >
          {TIMEFRAMES.map((timeframe) => {
            const active = timeframe === value;
            return (
              <button
                key={timeframe}
                type="button"
                aria-label={tr("Use {interval} strategy timeframe", { interval: timeframe })}
                aria-pressed={active}
                disabled={disabled}
                onClick={() => onChange(timeframe)}
                className={`min-w-8 shrink-0 rounded px-1.5 py-1 font-mono text-[11px] font-semibold leading-none transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/50 ${
                  active
                    ? "bg-accent text-white shadow-[0_1px_3px_rgba(124,58,237,0.3)]"
                    : "text-ink-2 hover:bg-surface hover:text-ink-1"
                } disabled:cursor-not-allowed ${active ? "" : "disabled:opacity-45"}`}
              >
                {timeframe}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function StrategyWorkspace({ strategy }: { strategy: StrategyWorkspaceStrategy }) {
  const t = useT();
  const tr = useUITranslation();
  const router = useRouter();
  const [pythonRequestKey, setPythonRequestKey] = useState(0);
  const [indicatorLibraryOpen, setIndicatorLibraryOpen] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [researchOpen, setResearchOpen] = useState(false);
  const [attachedIndicators, setAttachedIndicators] = useState(() => customIndicatorsSchema.parse(strategy.customIndicators ?? []));
  const isCrossMarket = strategy.language === "cross_market";
  const selectedUniverse = strategy.universe as { symbols?: string[]; exchange?: string; timeframe?: string } | null;
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [draftGraph, setDraftGraph] = useState<StrategyGraph | null>(null);
  const [appliedGraph, setAppliedGraph] = useState<StrategyGraph | null>(null);
  const [saveRequestKey, setSaveRequestKey] = useState<number | undefined>(undefined);
  const [isCanvasSaving, setIsCanvasSaving] = useState(false);
  const [hasPendingApply, setHasPendingApply] = useState(false);
  const [bottomTab, setBottomTab] = useState<BottomTab>("backtest");
  const pythonEditedRef = useRef(false);
  const savedPythonRef=useRef(strategy.pythonCode??"");
  const savedGraphRef=useRef<StrategyGraph|null>(null);
  const [graphEditorOpen, setGraphEditorOpen] = useState(false);
  const [language, setLanguage] = useState(strategy.language ?? "graph");
  const [pythonCode, setPythonCode] = useState(strategy.pythonCode ?? "");
  const [pythonEditorOpen, setPythonEditorOpen] = useState(false);
  const [pythonSaving, setPythonSaving] = useState(false);
  const [pythonError, setPythonError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");

  // Editable timeframe — synced from strategy prop on mount/strategy change
  const [currentTimeframe, setCurrentTimeframe] = useState(strategy.timeframe);
  const [isTimeframeSaving, setIsTimeframeSaving] = useState(false);
  const [paperSessionBusy, setPaperSessionBusy] = useState(false);
  const timeframeRequestRef = useRef(0);
  const timeframeSavingRef = useRef(false);

  // Sync currentTimeframe if the server prop changes (e.g. full-page re-render)
  useEffect(() => {
    setCurrentTimeframe(strategy.timeframe);
  }, [strategy.timeframe]);

  const parsedFromServer = useMemo(
    () => parseStrategyGraph(strategy),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [strategy.nodes, strategy.edges, strategy.language, strategy.pythonCode]
  );

  const displayGraph = appliedGraph ?? parsedFromServer;
  const initialNodes: StrategyNode[] = displayGraph.nodes;
  const initialEdges: StrategyEdge[] = displayGraph.edges;

  useEffect(() => {
    setAppliedGraph(null);
  }, [strategy.id]);

  // Track save status timeline
  useEffect(() => {
    if (isCanvasSaving) setSaveStatus("saving");
  }, [isCanvasSaving]);

  const handleApplyDraft = async () => {
    if(!draftGraph)return;
    setHasPendingApply(true);
    try {
      await persistStrategy({...draftGraph,language:"graph"});
      setAppliedGraph(draftGraph);setPythonCode(graphToPython(draftGraph));setLanguage("graph");
      setDraftGraph(null);setSaveError(null);setSaveStatus("saved");
    }catch(e){setSaveError(e instanceof Error?e.message:String(e));}
    finally{setHasPendingApply(false);}
  };

  const handleCancelDraft = () => setDraftGraph(null);

  const persistStrategy = async (patch: Record<string, unknown>) => {
    const res = await fetch(`/api/strategies/${strategy.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error ?? `Save failed (${res.status})`);
    }
    return await res.json() as StrategyWorkspaceStrategy;
  };

  const handleSavePython = async () => {
    if (pythonSaving) return false;
    setPythonSaving(true);
    setPythonError(null);
    setSaveStatus("saving");
    try {
      const saved=await persistStrategy({ language: "python", pythonCode });
      const graph=pythonToGraph(pythonCode) ?? (Array.isArray(saved.nodes) && saved.nodes.length ? parseStrategyGraph(saved):null);
      savedPythonRef.current=pythonCode;
      setAppliedGraph(graph??emptyGraph);
      setSaveError(graph ? null : t("This Python source cannot be represented as a graph. Your code is preserved."));
      setLanguage("python");
      setPythonError(graph? null : t("This Python source cannot be represented as a graph. Your code is preserved."));
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2500);
      return true;
    } catch (e) {
      setPythonError(e instanceof Error ? e.message : "Save failed");
      setSaveStatus("error");
      return false;
    } finally {
      setPythonSaving(false);
    }
  };

  /**
   * Switching language only changes which authoring surface is live. The
   * node graph and the Python source are stored side by side, so flipping
   * back and forth never discards either one.
   */
  const handleLanguageChange = async (next: "graph" | "python") => {
    if(next==="python"){
      if(language!=="python" && (!pythonCode || pythonCode===savedPythonRef.current))setPythonCode(graphToPython(displayGraph));
      setPythonEditorOpen(true);return;
    }
    if(language==="python"){
      const graph=pythonToGraph(pythonCode) ?? (pythonCode===savedPythonRef.current && pythonCode.includes("build_strategy") && displayGraph.nodes.length ? displayGraph:null);
      if(!graph){setSaveError(t("This Python source cannot be represented as a graph. Your code is preserved."));return;}
      setAppliedGraph(graph);
    }
    setGraphEditorOpen(true);
  };

  const handleTimeframeChange = async (newTf: string) => {
    if (timeframeSavingRef.current || newTf === currentTimeframe) return;

    const prevTf = currentTimeframe;
    const requestId = ++timeframeRequestRef.current;
    timeframeSavingRef.current = true;
    setCurrentTimeframe(newTf);
    setIsTimeframeSaving(true);
    setSaveError(null);
    setSaveStatus("saving");
    try {
      const res = await fetch(`/api/strategies/${strategy.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ timeframe: newTf }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        if (requestId !== timeframeRequestRef.current) return;
        setCurrentTimeframe(prevTf);
        setSaveError(data.error ?? "Failed to update timeframe");
        setSaveStatus("error");
      } else {
        const data = await res.json() as { timeframe?: string };
        if (requestId !== timeframeRequestRef.current) return;
        if (data.timeframe) setCurrentTimeframe(data.timeframe);
        setSaveStatus("saved");
        setTimeout(() => setSaveStatus("idle"), 2500);
      }
    } catch {
      if (requestId !== timeframeRequestRef.current) return;
      setCurrentTimeframe(prevTf);
      setSaveError("Network error updating timeframe");
      setSaveStatus("error");
    } finally {
      if (requestId === timeframeRequestRef.current) {
        timeframeSavingRef.current = false;
        setIsTimeframeSaving(false);
      }
    }
  };

  // Escape backs out of a pending delete — but not mid-request, where it is
  // already on its way to the server.
  useEffect(() => {
    if (!confirmDelete || deleting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setConfirmDelete(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [confirmDelete, deleting]);

  const handleDelete = async () => {
    if (deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetch(`/api/strategies/${strategy.id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setDeleteError(data.error ?? `Failed to delete (${res.status})`);
        setDeleting(false);
        return;
      }
      // replace, not push: this URL now 404s, so it must not stay in history.
      router.replace("/strategies");
      router.refresh();
    } catch (e) {
      setDeleteError(e instanceof Error ? e.message : "Network error");
      setDeleting(false);
    }
  };

  const onSaveSuccess = () => {
    if (isCrossMarket) router.refresh();
    setSaveError(null);

    setHasPendingApply(false);
    setSaveStatus("saved");
    setTimeout(() => setSaveStatus("idle"), 2500);
  };

  const onSaveError = (msg: string) => {
    setSaveError(msg);
    setHasPendingApply(false);
    setSaveStatus("error");
  };

  return (
    <div className="flex flex-col h-screen bg-[var(--bg)]">
      {/* Header */}
      <header className="flex h-[44px] shrink-0 items-center gap-3.5 border-b border-line bg-surface px-3.5">
        <Link
          href="/strategies"
          className="flex shrink-0 items-center gap-1 text-xs text-ink-2 transition-colors hover:text-ink-1"
        >
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 2.5 4.5 7 9 11.5" />
          </svg>
          {tr("Strategies")}
        </Link>
        <div className="h-[18px] w-px bg-line" />
        <span className="max-w-48 truncate text-sm font-bold text-ink-1">{strategy.name}</span>
        <div className="flex shrink-0 items-center rounded-md border border-line bg-surface-alt px-2 py-1">
          <span className="font-mono text-[11px] font-semibold text-ink-1">{isCrossMarket ? tr("{count} markets", { count: selectedUniverse?.symbols?.length ?? tr("All") }) : strategy.instrument}</span>
        </div>
        <div className="min-w-0 flex-1">
          {isCrossMarket ? <span className="text-xs text-ink-3">{selectedUniverse?.exchange} · {selectedUniverse?.timeframe} {tr("· Portfolio strategy")}</span> : <TimeframeStrip
            value={currentTimeframe}
            disabled={paperSessionBusy || isTimeframeSaving}
            paperSessionBusy={paperSessionBusy}
            onChange={handleTimeframeChange}
          />}
        </div>
        <div className="shrink-0 flex items-center gap-3">
          {!isCrossMarket && <div
            className="flex shrink-0 items-center rounded-md border border-line bg-surface-alt p-0.5"
            role="group"
            aria-label={tr("Strategy language")}
          >
            {(["graph", "python"] as const).map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => handleLanguageChange(lang)}
                aria-pressed={language === lang}
                className={`rounded-[5px] px-2.5 py-1 text-[11px] font-semibold transition ${
                  language === lang
                    ? "bg-surface text-ink-1 shadow-[0_1px_2px_rgba(0,0,0,0.08)]"
                    : "text-ink-3 hover:text-ink-2"
                }`}
              >
                {lang === "graph" ? tr("Graph") : "Python"}
              </button>
            ))}
          </div>}
          <SaveStatus status={saveStatus} />
          <button
            type="button"
            onClick={() => {
              if (isCrossMarket) {
                setSaveRequestKey(k => (k ?? 0) + 1);
                return;
              }
              if (graphEditorOpen) {
                // Canvas is mounted — deliver the save immediately.
                setSaveRequestKey((k) => (k ?? 0) + 1);
              } else if(language==="python") {
                void handleSavePython();
              } else {
                void persistStrategy({...displayGraph,language:"graph"}).then(onSaveSuccess).catch(e=>onSaveError(e.message));
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-line-strong bg-surface px-3.5 py-1.5 text-[12px] font-semibold text-ink-2 transition hover:bg-surface-alt"
          >
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 1.5h6l2 2v9H3z" />
              <path d="M5 1.5v3h4v-3M5 11h4" />
            </svg>
            {tr("Save")}
          </button>
          <button
            type="button"
            aria-label={tr("Delete strategy")}
            title={tr("Delete strategy")}
            onClick={() => setConfirmDelete(true)}
            disabled={deleting}
            className="inline-flex h-[30px] w-[30px] items-center justify-center rounded-md border border-line-strong bg-surface text-ink-3 transition hover:border-loss/40 hover:bg-loss-bg hover:text-loss disabled:cursor-not-allowed disabled:opacity-50"
          >
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2 3.5h10M5.5 3.5V2.5a1 1 0 0 1 1-1h1a1 1 0 0 1 1 1v1M3.5 3.5l.55 8.05a1 1 0 0 0 1 .95h3.9a1 1 0 0 0 1-.95L10.5 3.5M5.75 6v4M8.25 6v4" />
            </svg>
          </button>
        </div>
      </header>

      {/* Delete confirmation — same banner slot as the draft prompt below, so
          the decision lands where the page already asks for decisions. */}
      {confirmDelete && (
        <div
          role="alertdialog"
          aria-label={tr("Delete this strategy?")}
          className="flex shrink-0 flex-wrap items-center justify-between gap-4 border-b border-loss/30 bg-loss-bg px-4 py-2 text-xs"
        >
          <div className="min-w-0">
            <span className="font-semibold text-loss">
              {tr("Delete “")}{strategy.name}”?
            </span>
            <span className="ml-2 text-ink-2">
              {tr("It moves to Recently deleted, keeping its backtest runs and paper sessions. You can restore it from the strategies list.")}
            </span>
            {paperSessionBusy && (
              <span className="ml-2 font-semibold text-warn">
                {tr("A paper session is running — it will be stopped.")}
              </span>
            )}
          </div>
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmDelete(false)}
              disabled={deleting}
              className="rounded-md border border-line-strong bg-surface px-3 py-1 text-xs font-semibold text-ink-2 transition hover:bg-surface-alt disabled:cursor-not-allowed disabled:opacity-50"
            >
              {tr("Cancel")}
            </button>
            <button
              type="button"
              onClick={handleDelete}
              disabled={deleting}
              className="rounded-md bg-loss px-3 py-1 text-xs font-semibold text-white transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {deleting ? tr("Deleting…") : tr("Delete")}
            </button>
          </div>
        </div>
      )}

      {/* Delete error banner */}
      {deleteError && (
        <div className="shrink-0 border-b border-loss/30 bg-loss-bg px-4 py-2 text-xs text-loss">
          {tr(deleteError)}
        </div>
      )}

      {/* Apply-draft banner */}
      {draftGraph != null && (
        <div className="flex shrink-0 items-center justify-between gap-4 border-b border-warn/30 bg-warn-bg px-4 py-2 text-xs">
          <span className="font-medium text-warn">
            {tr("Draft ready — apply to replace the canvas and save.")}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleCancelDraft}
              className="rounded-md border border-line-strong bg-surface px-3 py-1 text-xs font-semibold text-ink-2 hover:bg-surface-alt"
            >
              {tr("Cancel")}
            </button>
            <button
              type="button"
              onClick={handleApplyDraft}
              className="rounded-md bg-warn px-3 py-1 text-xs font-semibold text-white shadow-[0_1px_4px_rgba(217,119,6,0.3)] hover:brightness-95"
            >
              {tr("Apply Strategy")}
            </button>
          </div>
        </div>
      )}

      {/* Save error banner */}
      {saveError && (
        <div className="border-b border-loss/30 bg-loss-bg px-4 py-2 text-xs text-loss">
          {tr(saveError)}
        </div>
      )}

      <div className="flex flex-wrap shrink-0 gap-3 border-b border-line px-4 py-2 text-xs">
        {!isCrossMarket && <button aria-expanded={builderOpen} onClick={() => setBuilderOpen(v => !v)} className="rounded-md border border-line px-3 py-2 font-semibold">{tr("AI Builder")}</button>}
        <button onClick={() => setIndicatorLibraryOpen(true)} className="rounded-md bg-accent px-3 py-2 font-semibold text-white">{tr("＋ Create indicator · Python / AI")}</button>
        <button onClick={() => setIndicatorLibraryOpen(true)} className="rounded-md border border-line px-3 py-2">{tr("Indicator library ({count})", { count: attachedIndicators.length })}</button>
        {isCrossMarket && <button disabled={paperSessionBusy} title={paperSessionBusy ? tr("Stop paper trading before editing Python strategy") : tr("Open the multi-market Python editor")} onClick={() => setPythonRequestKey(k=>k+1)} className="rounded-md border border-accent px-3 py-2 font-semibold text-accent disabled:opacity-50">{tr("Edit Python strategy")}</button>}
        {!isCrossMarket && <button onClick={() => setResearchOpen(v => !v)}>{researchOpen ? tr("Hide") : tr("Show")} {tr("indicator charts")}</button>}
      </div>
      {indicatorLibraryOpen && <IndicatorLibrary strategyId={strategy.id} attached={attachedIndicators} disabled={paperSessionBusy} onClose={() => setIndicatorLibraryOpen(false)} onChange={async defs => { await persistStrategy({customIndicators:defs}); setAttachedIndicators(defs); }} />}
      {researchOpen && !isCrossMarket && <div className="max-h-[55vh] shrink-0 overflow-auto"><ResearchChart strategyId={strategy.id} indicators={attachedIndicators}/></div>}
      <ExecutionTabs value={bottomTab} onChange={setBottomTab} busy={paperSessionBusy} />
      {isCrossMarket ? <CrossMarketWorkspace key={strategy.id}
        strategy={{ id: strategy.id, name: strategy.name, customIndicators: attachedIndicators, crossMarketKind: strategy.crossMarketKind ?? null, params: strategy.params, universe: strategy.universe, latestBacktest: strategy.latestBacktest }}
        pythonRequestKey={pythonRequestKey} activeTab={bottomTab} saveRequestKey={saveRequestKey}
        onSaveSuccess={onSaveSuccess} onError={onSaveError} onBusyChange={setPaperSessionBusy} /> : (
      <div className="flex min-h-0 flex-1">
        {/* Center — Backtest / Paper panels */}
        <div className="flex-1 min-w-0 flex flex-col min-h-0 overflow-hidden">
          {/* Kept-mounted panels */}
          <div className="flex-1 min-h-0 overflow-hidden">
            <div className="h-full" style={bottomTab !== "backtest" ? { display: "none" } : undefined}>
              <ErrorBoundary label={tr("Backtest")}>
                <BacktestPanel
                  strategyId={strategy.id}
                  strategyInstrument={strategy.instrument}
                  strategyTimeframe={currentTimeframe}
                  disableRun={isCanvasSaving || hasPendingApply}
                  activeTab={bottomTab}
                  paperSessionBusy={paperSessionBusy}
                  onTabChange={setBottomTab}
                />
              </ErrorBoundary>
            </div>
            <div className="h-full" style={bottomTab !== "paper" ? { display: "none" } : undefined}>
              <ErrorBoundary label={tr("Paper Trading")}>
                <PaperTradingPanel
                  strategyId={strategy.id}
                  strategyInstrument={strategy.instrument}
                  strategyTimeframe={currentTimeframe}
                  disableRun={isCanvasSaving || hasPendingApply}
                  activeTab={bottomTab}
                  onTabChange={setBottomTab}
                  onSessionBusyChange={setPaperSessionBusy}
                />
              </ErrorBoundary>
            </div>
          </div>
        </div>

        {/* Right rail */}
        <div className={`w-[440px] shrink-0 border-l border-line bg-surface flex-col min-h-0 ${builderOpen ? "flex" : "hidden"}`}>
          {/* AI Builder — always open, fills available height */}
          <div className="flex-1 min-h-0 overflow-hidden">
            <ErrorBoundary label={tr("AI Builder")}>
              <AiBuilderPanel
                strategyId={strategy.id}
                open={builderOpen}
                onClose={() => setBuilderOpen(false)}
                onDraft={(g) => setDraftGraph(g)}
                onPython={(code)=>{pythonEditedRef.current=true;setPythonCode(code);setPythonEditorOpen(true);}}
                onError={setSaveError}
                canvasGraph={displayGraph}
              />
            </ErrorBoundary>
          </div>
          {/* Strategy Logic Panel — collapsible, at bottom */}
          {builderOpen && <StrategyLogicPanel
            graph={displayGraph}
            onEdit={() =>
              language === "python"
                ? setPythonEditorOpen(true)
                : setGraphEditorOpen(true)
            }
          />}
        </div>
      </div>

      )}

      {/* Graph editor overlay */}
      {graphEditorOpen && (
        <GraphEditorOverlay
          customIndicators={attachedIndicators}
          onCreateIndicator={() => setIndicatorLibraryOpen(true)}
          strategyId={strategy.id}
          initialNodes={initialNodes}
          initialEdges={initialEdges}
          saveRequestKey={saveRequestKey}
          onSaveSuccess={(graph) => {savedGraphRef.current={nodes:graph.nodes,edges:graph.edges};savedPythonRef.current=graphToPython(graph);setPythonCode(savedPythonRef.current);setLanguage("graph");onSaveSuccess();}}
          onSaveError={onSaveError}
          onSavingChange={setIsCanvasSaving}
          onClose={() => {setGraphEditorOpen(false);if(savedGraphRef.current)setAppliedGraph(savedGraphRef.current);savedGraphRef.current=null;}}
        />
      )}

      {/* Python editor overlay */}
      {pythonEditorOpen && (
        <PythonEditorOverlay
          code={pythonCode}
          saving={pythonSaving}
          error={pythonError}
          onChange={(code) => {
            pythonEditedRef.current = true;
            setPythonCode(code);
          }}
          onSave={handleSavePython}
          onClose={async () => {
            if (pythonSaving) return;
            if (pythonEditedRef.current && pythonCode !== savedPythonRef.current && !(await handleSavePython())) return;
            pythonEditedRef.current = false;
            setPythonEditorOpen(false);
          }}
        />
      )}
    </div>
  );
}
