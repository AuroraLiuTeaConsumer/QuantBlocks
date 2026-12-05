"use client";

import { useState, type ReactNode } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { resolveInstrument } from "@/lib/market-data/types";
import type { StrategyGraph } from "@/lib/strategy/graphTypes";
import { useBacktestRun, type BacktestFailure, type LatestBacktest } from "./useBacktestRun";
import { usePaperSession } from "./usePaperSession";
import { StatBar, type Stat, type Stage } from "./StatBar";
import type { TradeLocation } from "./HistoryChart";
import { ChartPanel } from "./ChartPanel";
import { RecordsColumn, type RecordsTab } from "./RecordsColumn";
import { ResultsDock, type DockTab } from "./ResultsDock";
import { ParameterWorkshop } from "./ParameterWorkshop";
import { EditorRail, GraphMode, SetupPanel, LiveDrawer, type RailPanel, type EditorMode } from "./EditorRail";
import dynamic from "next/dynamic";
const LivePanel = dynamic(() => import("./LivePanel").then((m) => m.LivePanel), { ssr: false });
import { MobileWorkspace } from "./MobileWorkspace";
import { useIsMobile } from "@/lib/useIsMobile";
import { verdictFor, VERDICT_STYLE, type SplitLike } from "./overfit";
import { fmtNum, fmtPct, fmtUsd, isNum, toneOf } from "./format";
import type { BacktestSettings } from "@/lib/backtest/settings";

export function SingleMarketLayout(props: {
  strategy: { id: string; name: string; instrument: string };
  latestBacktest: LatestBacktest;
  /** A run started after latestBacktest that is still going: resumed on load. */
  backtestInFlight?: { id: string } | null;
  /** A run started after latestBacktest that failed or was cut off. */
  backtestFailed?: BacktestFailure | null;
  timeframe: string;
  timeframeLocked: string | null;
  onTimeframe: (tf: string) => void;
  disableRun: boolean;
  onPaperBusy: (busy: boolean) => void;
  saveStatus: "idle" | "saving" | "saved" | "error";
  onRename: (name: string) => Promise<void>;
  onChangeMarket?: (instrument: string, progress: (text: string) => void) => Promise<void>;
  /** Fixed order sizes (coin units) in the rules, for the market picker's sizing note. */
  fixedQty?: number[];
  onDelete: () => void;
  onDuplicate?: () => void;
  onShare?: () => void;
  banners: ReactNode;
  language: string;
  graph: StrategyGraph;
  pythonCode: string;
  onOpenGraph: () => void;
  onOpenPython: () => void;
  onSaveGraph: (graph: StrategyGraph) => Promise<void>;
  paramsLocked: string | null;
  onCreateIndicator: () => void;
  /** Paper-session capital and fees (the backtest's own come from the saved setup). */
  initialCapital: number;
  feeBps: number;
  backtestSettings: BacktestSettings;
  /** Account risk controls, rendered inside Setup. */
  accountRules: ReactNode;
  ai: (options: ReturnType<typeof useBacktestRun>["runOptions"], busy:boolean) => ReactNode;
}) {
  const tr = useUITranslation();
  const { strategy } = props;
  const bt = useBacktestRun({
    strategyId: strategy.id,
    strategyTimeframe: props.timeframe,
    disableRun: props.disableRun,
    latestBacktest: props.latestBacktest,
    backtestInFlight: props.backtestInFlight ?? null,
    backtestFailed: props.backtestFailed ?? null,
    savedSettings: props.backtestSettings,
  });
  const paper = usePaperSession({
    strategyId: strategy.id,
    strategyTimeframe: props.timeframe,
    disableRun: props.disableRun,
    onSessionBusyChange: props.onPaperBusy,
  });

  const [records, setRecords] = useState<RecordsTab | null>(null);
  const [dock, setDock] = useState<DockTab>("performance");
  const [panel, setPanel] = useState<RailPanel>("strategy");
  const [mode, setMode] = useState<EditorMode>("ai");
  const isMobile = useIsMobile();
  const [mobileTab, setMobileTab] = useState("chart");
  const [mobileSettings, setMobileSettings] = useState<string | null>(null);
  const [mobileLive, setMobileLive] = useState(false);
  const [rulesMode, setRulesMode] = useState<"params" | "graph">("params");

  // Default the records column to whichever run actually has data.
  const recordsTab: RecordsTab = records ?? (paper.session ? "paper" : "backtest");
  const [selection, select] = useState<{source: RecordsTab; trade: TradeLocation; key:number} | null>(null);
  const locate = (trade: TradeLocation) => {
    select(previous => ({source: recordsTab, trade, key: (previous?.key ?? 0) + 1}));
    setMobileTab("chart");
  };
  const location = selection?.source === recordsTab ? selection.trade : null;
  const changeRecords = (tab: RecordsTab) => {select(null); setRecords(tab);};
  // Equity chart click: show that moment on the market chart and open the
  // trade that was running then in the backtest trade list.
  const [pickedTrade, setPickedTrade] = useState<{ key: string; n: number } | null>(null);
  const pickEquity = (time: string, trade: { key: string; side: string } | null) => {
    setRecords("backtest");
    setPickedTrade(p => trade ? { key: trade.key, n: (p?.n ?? 0) + 1 } : null);
    select(previous => ({source: "backtest", trade: {time, price: null, side: trade?.side ?? "", label: trade ? "Equity · in trade" : "Equity"}, key: (previous?.key ?? 0) + 1}));
    setMobileTab("chart");
  };

  const split = bt.split as SplitLike | null;
  const verdict = bt.metrics ? verdictFor(split, bt.splitUnavailable) : null;
  const s = paper.session;
  const stage: Stage = paper.isRunning ? "Paper" : bt.metrics || s ? "Backtested" : "Draft";
  const mapping = resolveInstrument(strategy.instrument);
  const coin = strategy.instrument.charAt(0).toUpperCase();

  const stats: Stat[] = [{ label: "Market", value: `${strategy.instrument} · ${props.timeframe}`, tip: `${mapping?.exchange ?? ""} perpetual, ${props.timeframe} bars` }];
  if (s && isNum(s.equity)) {
    const pnl = s.equity - props.initialCapital;
    stats.push({ label: "Equity", value: fmtUsd(s.equity), tip: "Paper session equity" });
    stats.push({ label: "Net P&L", value: `${fmtUsd(pnl, 2, true)} / ${fmtPct((pnl / props.initialCapital) * 100)}`, color: toneOf(pnl), tip: `On ${fmtUsd(props.initialCapital, 0)} starting capital, paper session` });
  } else if (bt.metrics) {
    stats.push({ label: "Return", value: fmtPct(bt.metrics.totalReturnPct), color: toneOf(bt.metrics.totalReturnPct), tip: "Last backtest, full period" });
    stats.push({ label: "Net P&L", value: fmtUsd(bt.metrics.netPnl, 2, true), color: toneOf(bt.metrics.netPnl), tip: "Net of fees and slippage, on the run's starting capital" });
  }
  if (split && isNum(split.train.metrics?.sharpe) && isNum(split.test.metrics?.sharpe)) {
    stats.push({
      label: "Sharpe IS → OOS",
      value: `${fmtNum(split.train.metrics!.sharpe)} → ${fmtNum(split.test.metrics!.sharpe)}`,
      color: verdict ? VERDICT_STYLE[verdict.level].fg : undefined,
      tip: "Backtest Sharpe in-sample vs out-of-sample",
    });
  } else if (bt.metrics) {
    stats.push({ label: "Sharpe", value: fmtNum(bt.metrics.sharpe), tip: "Annualised, full period" });
  }
  const dd = s?.metrics?.maxDrawdownPct ?? bt.metrics?.maxDrawdownPct;
  if (isNum(dd)) stats.push({ label: "Max drawdown", value: fmtPct(-Math.abs(dd)), color: "var(--red)", tip: s?.metrics ? "Paper session, peak to trough" : "Last backtest, peak to trough" });
  if (verdict) {
    const st = VERDICT_STYLE[verdict.level];
    stats.push({ label: "Overfit check", value: `${st.icon} ${tr(verdict.stat)}`, color: st.fg, tip: verdict.title });
  }

  if (isMobile) {
    const exchangeLabel = mapping?.exchange === "hyperliquid" ? "Hyperliquid" : mapping?.exchange === "bybit" ? "Bybit" : "Binance";
    const headline = s && isNum(s.equity)
      ? { label: "Paper P&L", value: fmtPct(((s.equity - props.initialCapital) / props.initialCapital) * 100), color: toneOf(s.equity - props.initialCapital) }
      : bt.metrics
        ? { label: "Backtest return", value: fmtPct(bt.metrics.totalReturnPct), color: toneOf(bt.metrics.totalReturnPct) }
        : null;
    const showPaper = () => { setRecords("paper"); setDock("paper"); setMobileTab("trades"); };
    return (
      <>
      <MobileWorkspace
        name={strategy.name}
        subtitle={`${strategy.instrument} · ${props.timeframe} · ${tr("Single market")}`}
        stage={stage}
        saveStatus={props.saveStatus}
        onRename={props.onRename}
        market={props.onChangeMarket ? { current: strategy.instrument, onChange: props.onChangeMarket, fixedQty: props.fixedQty } : undefined}
        onDelete={props.onDelete}
        onDuplicate={props.onDuplicate}
        onShare={props.onShare}
        headline={headline ? { ...headline, label: tr(headline.label) } : null}
        overfit={bt.metrics ? { split, unavailable: bt.splitUnavailable } : null}
        stats={stats.filter((x) => x.label !== "Market" && x.label !== "Overfit check")}
        banners={props.banners}
        tab={mobileTab}
        onTab={setMobileTab}
        tabs={[
          {
            id: "chart",
            label: "Chart",
            scroll: false,
            content: <div className="flex min-h-0 flex-1 flex-col pb-14"><ChartPanel key={strategy.id} bt={bt} paper={paper} source={recordsTab} strategyId={strategy.id} location={location} locationKey={selection?.key ?? 0} clearLocation={() => select(null)} graph={props.graph} onSaveGraph={props.onSaveGraph} paramsLocked={props.paramsLocked} onCreateIndicator={props.onCreateIndicator} instrument={strategy.instrument} exchangeLabel={exchangeLabel} /></div>,
          },
          {
            id: "results",
            label: "Results",
            scroll: false,
            content: <ResultsDock compact bt={bt} paper={paper} tab={dock} onTab={setDock} onEditSplit={() => setMobileSettings("setup")} initialCapital={props.initialCapital} />,
          },
          { id: "trades", label: "Trades", scroll: false, content: <RecordsColumn bt={bt} paper={paper} tab={recordsTab} onTab={changeRecords} locate={locate} strategyId={strategy.id} className="w-full flex-1 rounded-none pb-14" /> },
          {
            id: "rules",
            label: "Rules",
            content: (
              <div className="flex flex-col gap-3 px-4 pb-20 pt-3">
                <div role="tablist" aria-label={tr("Edit strategy with")} className="flex rounded-[9px] bg-surface-alt p-[3px]">
                  {(["params", "graph"] as const).map((m) => (
                    <button key={m} type="button" role="tab" aria-selected={rulesMode === m} onClick={() => setRulesMode(m)} className={`h-[34px] flex-1 rounded-[7px] text-[13px] ${rulesMode === m ? "bg-surface shadow-[0_1px_2px_rgba(4,6,12,0.08)]" : "text-ink-2"}`}>
                      {tr(m === "graph" ? "Graph" : "Parameters")}
                    </button>
                  ))}
                </div>
                {rulesMode === "graph" ? <GraphMode graph={props.graph} language={props.language} onOpen={props.onOpenGraph} /> : <ParameterWorkshop graph={props.graph} language={props.language} disabled={!!props.paramsLocked} disabledReason={props.paramsLocked} onSave={props.onSaveGraph} onOpenCode={props.onOpenPython} onOpenGraph={props.onOpenGraph} />}
              </div>
            ),
          },
        ]}
        ai={props.ai(bt.runOptions, props.disableRun)}
        settings={[
          { id: "setup", label: "Setup", content: <SetupPanel bt={bt} instrument={strategy.instrument} timeframe={props.timeframe} timeframeLocked={props.timeframeLocked} onTimeframe={props.onTimeframe} accountRules={props.accountRules} /> },
        ]}
        settingsTab={mobileSettings}
        onSettingsTab={setMobileSettings}
        actions={
          <>
            <button type="button" onClick={() => { setMobileTab("results"); setDock("performance"); void bt.run(); }} disabled={!bt.canRun} className="hl-btn-primary h-11 flex-1 text-[14px]">
              {bt.status === "running" ? tr("Running…") : tr("Run backtest")}
            </button>
            {paper.isRunning ? (
              <button type="button" onClick={showPaper} className="hl-btn-sage flex h-11 flex-1 items-center justify-center gap-1.5 text-[14px]">
                <span className="h-1.5 w-1.5 rounded-full bg-[#145f56]" />{tr("Paper running")}
              </button>
            ) : (
              <button type="button" onClick={() => { showPaper(); void paper.start(); }} disabled={!paper.canStart} className="hl-btn-outline h-11 flex-1 text-[14px] disabled:opacity-50">
                {tr(paper.loading ? "Starting…" : "Start paper")}
              </button>
            )}
            <button type="button" onClick={() => setMobileLive(true)} className="hl-btn-outline h-11 shrink-0 px-3 text-[12.5px]">{tr("Go live")}</button>
          </>
        }
      />
      {mobileLive && (
        <LiveDrawer title={tr("Go live · {m}", { m: strategy.instrument })} onClose={() => setMobileLive(false)}>
          <LivePanel strategyId={strategy.id} instrument={strategy.instrument} language={props.language} />
        </LiveDrawer>
      )}
      </>
    );
  }

  return (
    <div className="flex min-h-[760px] flex-1 flex-wrap gap-1 lg:h-[calc(100dvh-90px)] lg:min-h-[640px] lg:flex-none lg:flex-nowrap">
      <div className="flex min-h-0 min-w-0 flex-[999_1_720px] flex-col gap-1">
        <StatBar
          strategyId={strategy.id}
          name={strategy.name}
          coin={coin}
          stage={stage}
          stats={stats}
          saveStatus={props.saveStatus}
          onRename={props.onRename}
          onDelete={props.onDelete}
          onDuplicate={props.onDuplicate}
          onShare={props.onShare}
          market={props.onChangeMarket ? { current: strategy.instrument, onChange: props.onChangeMarket, fixedQty: props.fixedQty } : undefined}
        />
        {props.banners}
        <div className="flex min-h-[300px] flex-1 flex-wrap gap-1 md:flex-nowrap">
          <ChartPanel key={strategy.id} bt={bt} paper={paper} source={recordsTab} strategyId={strategy.id} location={location} locationKey={selection?.key ?? 0} clearLocation={() => select(null)} graph={props.graph} onSaveGraph={props.onSaveGraph} paramsLocked={props.paramsLocked} onCreateIndicator={props.onCreateIndicator} instrument={strategy.instrument} exchangeLabel={mapping?.exchange === "hyperliquid" ? "Hyperliquid" : mapping?.exchange === "bybit" ? "Bybit" : "Binance"} />
          <RecordsColumn bt={bt} paper={paper} tab={recordsTab} onTab={changeRecords} locate={locate} strategyId={strategy.id} selectedKey={pickedTrade} />
        </div>
        <ResultsDock
          bt={bt}
          paper={paper}
          tab={dock}
          onTab={setDock}
          onEditSplit={() => setPanel("setup")}
          onPickEquity={pickEquity}
          initialCapital={props.initialCapital}
        />
      </div>
      <EditorRail
        strategyId={strategy.id}
        panel={panel}
        onPanel={setPanel}
        mode={mode}
        onMode={setMode}
        language={props.language}
        ai={props.ai(bt.runOptions, props.disableRun)}
        graph={props.graph}
        pythonCode={props.pythonCode}
        onOpenGraph={props.onOpenGraph}
        onOpenPython={props.onOpenPython}
        onSaveGraph={props.onSaveGraph}
        paramsLocked={props.paramsLocked}
        bt={bt}
        paper={paper}
        instrument={strategy.instrument}
        timeframe={props.timeframe}
        timeframeLocked={props.timeframeLocked}
        onTimeframe={props.onTimeframe}
        accountRules={props.accountRules}
        onShowPaper={() => { setDock("paper"); setRecords("paper"); }}
      />
    </div>
  );
}
