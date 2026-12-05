"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { BacktestFailure } from "@/components/workspace/useBacktestRun";
import { AccountRulesPanel } from "./AccountRulesPanel";
import { IndicatorLibrary } from "./IndicatorLibrary";
import { customIndicatorsSchema } from "@/lib/indicators/custom-schema";
import { useState, useEffect, useMemo, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AiBuilderPanel } from "./AiBuilderPanel";
import dynamic from "next/dynamic";
// Cross-market strategies are the minority: keep their workspace out of the
// single-market bundle.
const CrossMarketWorkspace = dynamic(() => import("../cross-market/CrossMarketWorkspace").then((m) => m.CrossMarketWorkspace));
const GraphEditorOverlay=dynamic(()=>import("./GraphEditorOverlay").then(m=>m.GraphEditorOverlay),{ssr:false});
import { graphToPython, pythonToGraph } from "@/lib/strategy/python-source";
const PythonEditorOverlay = dynamic(() => import("./PythonEditorOverlay").then((m) => m.PythonEditorOverlay), { ssr: false });
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { StrategyGraphSchema } from "@/lib/strategy/graphTypes";
import type { StrategyGraph, StrategyNode, StrategyEdge } from "@/lib/strategy/graphTypes";
import { DEFAULT_CONFIG } from "@/lib/backtest/backtest";
import type { BacktestSettings } from "@/lib/backtest/settings";
import { SingleMarketLayout } from "@/components/workspace/SingleMarketLayout";
import { StatBar } from "@/components/workspace/StatBar";
import { ShareCodeDialog } from "./ShareCodeDialogs";
import { AI_SEED_KEY } from "@/components/new-strategy/NewStrategyProvider";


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
  accountRules?:unknown;
  backtestSettings?: BacktestSettings;
  customIndicators?: unknown;
  crossMarketKind?: string | null;
  params?: unknown;
  universe?: unknown;
  latestBacktest?: unknown;
  backtestInFlight?: { id: string } | null;
  backtestFailed?: BacktestFailure | null;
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

export function StrategyWorkspace({ strategy }: { strategy: StrategyWorkspaceStrategy }) {
  const tr = useUITranslation();
  const [reviewRevision,reviewSaved]=useState(0);
  useEffect(()=>{
    const key="qb:builderSaved:"+strategy.id;
    if(sessionStorage.getItem(key)){sessionStorage.removeItem(key);reviewSaved(n=>n+1);}
  },[strategy.id]);
  const router = useRouter();
  const [pythonRequestKey] = useState(0);
  const [indicatorLibraryOpen, setIndicatorLibraryOpen] = useState(false);
  const [seedPrompt, setSeedPrompt] = useState<string | null>(null);
  const [strategyName, setStrategyName] = useState(strategy.name);
  useEffect(() => setStrategyName(strategy.name), [strategy.name]);
  // A strategy created from the New strategy dialog carries its first AI prompt.
  useEffect(() => {
    try {
      const seed = sessionStorage.getItem(AI_SEED_KEY(strategy.id));
      if (seed) setSeedPrompt(seed);
    } catch { /* ignore */ }
  }, [strategy.id]);
  const consumeSeed = () => {
    setSeedPrompt(null);
    try { sessionStorage.removeItem(AI_SEED_KEY(strategy.id)); } catch { /* ignore */ }
  };
  const [attachedIndicators, setAttachedIndicators] = useState(() => customIndicatorsSchema.parse(strategy.customIndicators ?? []));
  const isCrossMarket = strategy.language === "cross_market";
  const selectedUniverse = strategy.universe as { symbols?: string[]; exchange?: string; timeframe?: string } | null;
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const duplicatingRef = useRef(false);
  /** Copy the strategy (not its results) and open the copy. */
  const duplicate = async () => {
    if (duplicatingRef.current) return;
    duplicatingRef.current = true;
    setSaveError(null);
    try {
      const r = await fetch(`/api/strategies/${strategy.id}/duplicate`, { method: "POST" });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      router.push(`/strategies/${d.id}`);
    } catch (e) {
      setSaveError(tr("Couldn't duplicate the strategy: {msg}", { msg: e instanceof Error ? e.message : String(e) }));
    } finally {
      duplicatingRef.current = false;
    }
  };
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [appliedGraph, setAppliedGraph] = useState<StrategyGraph | null>(null);
  const [saveRequestKey, setSaveRequestKey] = useState<number | undefined>(undefined);
  const [isCanvasSaving, setIsCanvasSaving] = useState(false);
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
    if(["pythonCode","nodes","edges","customIndicators"].some(k=>k in patch)) reviewSaved(n=>n+1);
    return await res.json() as StrategyWorkspaceStrategy;
  };

  // Parameter workshop: save edited node parameters on the current graph.
  const saveGraphParams = async (graph: StrategyGraph) => {
    setSaveStatus("saving");
    try {
      const saved = await persistStrategy({ nodes: graph.nodes, edges: graph.edges });
      setAppliedGraph(graph);
      savedPythonRef.current = saved.pythonCode ?? graphToPython(graph);
      setPythonCode(savedPythonRef.current);
      onSaveSuccess();
    } catch (e) {
      setSaveStatus("error");
      throw e;
    }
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
      setSaveError(graph ? null : "This Python source cannot be represented as a graph. Your code is preserved.");
      setLanguage("python");
      setPythonError(graph? null : "This Python source cannot be represented as a graph. Your code is preserved.");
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
      if(!graph){setSaveError("This Python source cannot be represented as a graph. Your code is preserved.");return;}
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
    if (isCrossMarket) { reviewSaved(n=>n+1); router.refresh(); }
    setSaveError(null);

    setSaveStatus("saved");
    setTimeout(() => setSaveStatus("idle"), 2500);
  };

  const onSaveError = (msg: string) => {
    setSaveError(msg);
    setSaveStatus("error");
  };

  // Switch the market of a single-market strategy. Errors (running paper
  // session, market not listed/trading) are thrown to the picker so they show
  // there. Candles are prefetched so the chart has data right away; a failed
  // prefetch is not fatal (backtests and paper start ingest on demand).
  const handleMarketChange = async (instrument: string, progress: (text: string) => void) => {
    progress(tr("Switching to {m}…", { m: instrument }));
    await persistStrategy({ instrument });
    progress(tr("Loading 90 days of {m} history…", { m: instrument }));
    await fetch("/api/market-data/ingest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ instrument, timeframe: currentTimeframe, days: 90 }),
    }).catch(() => undefined);
    router.refresh();
  };

  const handleRename = async (name: string) => {
    setSaveStatus("saving");
    try {
      await persistStrategy({ name });
      setStrategyName(name);
      setSaveStatus("saved");
      setTimeout(() => setSaveStatus("idle"), 2500);
      router.refresh();
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "Rename failed");
      setSaveStatus("error");
    }
  };

  const accountRulesPanel = (embedded: boolean) => (
    <AccountRulesPanel embedded={embedded} allowPerOrder={!isCrossMarket} key={strategy.id + JSON.stringify(strategy.accountRules)} initial={strategy.accountRules}
      disabled={paperSessionBusy} save={async accountRules => { await persistStrategy({accountRules}); router.refresh(); }} />
  );
  const banners = (
    <>
      {/* Single-market strategies show account risk inside Setup, next to capital and costs. */}
      {isCrossMarket && accountRulesPanel(false)}
      {confirmDelete && (
        <div role="alertdialog" aria-label={tr("Delete this strategy?")} className="hl-panel flex shrink-0 flex-wrap items-center justify-between gap-4 px-4 py-2.5 text-[12.5px]">
          <div className="min-w-0">
            <span className="text-loss-ink">{tr("Delete “")}{strategyName}”?</span>
            <span className="ml-2 text-ink-2">{tr("It moves to Recently deleted, keeping its backtest runs and paper sessions. You can restore it from the strategies list.")}</span>
            {paperSessionBusy && <span className="ml-2 text-sage-ink">{tr("A paper session is running — it will be stopped.")}</span>}
          </div>
          <div className="flex shrink-0 gap-2">
            <button type="button" autoFocus onClick={() => setConfirmDelete(false)} disabled={deleting} className="hl-btn-secondary h-8 px-3 text-[12.5px]">{tr("Cancel")}</button>
            <button type="button" onClick={handleDelete} disabled={deleting} className="h-8 rounded-lg bg-loss-mark px-3 text-[12.5px] text-white disabled:opacity-50">{deleting ? tr("Deleting…") : tr("Delete")}</button>
          </div>
        </div>
      )}
      {(deleteError || saveError) && (
        <div role="alert" className="flex shrink-0 items-center justify-between gap-3 bg-loss-bg px-4 py-2 text-[12.5px] text-loss-ink">
          <span>{tr(deleteError ?? saveError ?? "")}</span>
          <button type="button" onClick={() => { setDeleteError(null); setSaveError(null); }} aria-label={tr("Dismiss")} className="text-loss-ink">×</button>
        </div>
      )}
    </>
  );

  const overlays = (
    <>
      {shareOpen && <ShareCodeDialog strategyId={strategy.id} onClose={() => setShareOpen(false)} />}
      {indicatorLibraryOpen && <IndicatorLibrary strategyId={strategy.id} attached={attachedIndicators} disabled={paperSessionBusy} onClose={() => setIndicatorLibraryOpen(false)} onChange={async defs => { await persistStrategy({customIndicators:defs}); setAttachedIndicators(defs); }} />}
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
          onClose={() => {
            // Done awaits the final save. The canvas may unmount before its
            // last saving-state effect reaches the workspace.
            setIsCanvasSaving(false);
            setGraphEditorOpen(false);
            if (savedGraphRef.current) {
              setAppliedGraph(savedGraphRef.current);
              reviewSaved(n => n + 1);
              savedGraphRef.current = null;
            }
          }}
        />
      )}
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
    </>
  );

  if (isCrossMarket) {
    return (
      <>
        <CrossMarketWorkspace key={strategy.id}
          strategy={{ id: strategy.id, name: strategyName, customIndicators: attachedIndicators, crossMarketKind: strategy.crossMarketKind ?? null, params: strategy.params, universe: strategy.universe, latestBacktest: strategy.latestBacktest }}
          pythonRequestKey={pythonRequestKey} saveRequestKey={saveRequestKey}
          seedPrompt={seedPrompt} onSeedConsumed={consumeSeed}
          onCreateIndicator={() => setIndicatorLibraryOpen(true)}
          mobile={{ name: strategyName, saveStatus, onRename: handleRename, onDelete: () => setConfirmDelete(true), onDuplicate: () => void duplicate(), onShare: () => setShareOpen(true), banners }}
          renderHeader={(stats, stage) => (
            <>
              <StatBar
                strategyId={strategy.id}
                name={strategyName}
                coin="Σ"
                stage={stage}
                stats={stats}
                saveStatus={saveStatus}
                onRename={handleRename}
                onDelete={() => setConfirmDelete(true)}
                onDuplicate={() => void duplicate()}
                onShare={() => setShareOpen(true)}
              />
              {banners}
            </>
          )}
          onSaveSuccess={onSaveSuccess} onError={(m) => (m ? onSaveError(m) : setSaveError(null))} onBusyChange={setPaperSessionBusy} />
        {overlays}
      </>
    );
  }

  return (
    <>
      <SingleMarketLayout
        strategy={{ ...strategy, name: strategyName }}
        latestBacktest={strategy.latestBacktest as Parameters<typeof SingleMarketLayout>[0]["latestBacktest"]}
        backtestInFlight={strategy.backtestInFlight ?? null}
        backtestFailed={strategy.backtestFailed ?? null}
        timeframe={currentTimeframe}
        timeframeLocked={paperSessionBusy ? tr("Stop the paper session to change timeframe.") : isTimeframeSaving ? tr("Saving timeframe…") : null}
        onTimeframe={handleTimeframeChange}
        disableRun={isCanvasSaving || isTimeframeSaving}
        onPaperBusy={setPaperSessionBusy}
        saveStatus={saveStatus}
        onRename={handleRename}
        onChangeMarket={handleMarketChange}
        fixedQty={displayGraph.nodes.flatMap((n) => {
          const d = n.type === "open_position" ? (n.data as { qtyType?: string; qty?: number }) : null;
          return d && (d.qtyType ?? "fixed") === "fixed" && typeof d.qty === "number" ? [d.qty] : [];
        })}
        onDelete={() => setConfirmDelete(true)}
        onDuplicate={() => void duplicate()}
        onShare={() => setShareOpen(true)}
        banners={banners}
        language={language}
        graph={displayGraph}
        pythonCode={language === "python" ? pythonCode : (pythonCode || graphToPython(displayGraph))}
        onOpenGraph={() => void handleLanguageChange("graph")}
        onOpenPython={() => void handleLanguageChange("python")}
        onSaveGraph={saveGraphParams}
        paramsLocked={paperSessionBusy ? tr("Stop the paper session to change parameters.") : isCanvasSaving ? tr("Saving graph…") : null}
        onCreateIndicator={() => setIndicatorLibraryOpen(true)}
        initialCapital={DEFAULT_CONFIG.initialCapital}
        feeBps={DEFAULT_CONFIG.feeBps}
        backtestSettings={strategy.backtestSettings ?? {}}
        accountRules={accountRulesPanel(true)}
        ai={(options,busy) => (
          <ErrorBoundary label={tr("AI Builder")}>
            <AiBuilderPanel strategyId={strategy.id} options={options} disabled={busy}
              seedPrompt={seedPrompt} onSeedConsumed={consumeSeed}/>
          </ErrorBoundary>
        )}
      />
      {overlays}
    </>
  );
}
