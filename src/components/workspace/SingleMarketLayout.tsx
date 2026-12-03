"use client";

import { useState, type ReactNode } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { INSTRUMENT_MAP } from "@/lib/market-data/types";
import type { StrategyGraph } from "@/lib/strategy/graphTypes";
import type { CustomIndicator } from "@/lib/indicators/custom-schema";
import { useBacktestRun, type LatestBacktest } from "./useBacktestRun";
import { usePaperSession } from "./usePaperSession";
import { StatBar, type Stat, type Stage } from "./StatBar";
import { ChartPanel } from "./ChartPanel";
import { RecordsColumn, type RecordsTab } from "./RecordsColumn";
import { ResultsDock, type DockTab } from "./ResultsDock";
import { EditorRail, type RailPanel, type EditorMode } from "./EditorRail";
import { verdictFor, VERDICT_STYLE, type SplitLike } from "./overfit";
import { fmtNum, fmtPct, fmtUsd, isNum, toneOf } from "./format";

export function SingleMarketLayout(props: {
  strategy: { id: string; name: string; instrument: string };
  latestBacktest: LatestBacktest;
  timeframe: string;
  timeframeLocked: string | null;
  onTimeframe: (tf: string) => void;
  disableRun: boolean;
  onPaperBusy: (busy: boolean) => void;
  saveStatus: "idle" | "saving" | "saved" | "error";
  onRename: (name: string) => Promise<void>;
  onDelete: () => void;
  banners: ReactNode;
  language: string;
  graph: StrategyGraph;
  pythonCode: string;
  onOpenGraph: () => void;
  onOpenPython: () => void;
  attached: CustomIndicator[];
  onCreateIndicator: () => void;
  initialCapital: number;
  feeBps: number;
  ai: (options: ReturnType<typeof useBacktestRun>["runOptions"], busy:boolean) => ReactNode;
}) {
  const tr = useUITranslation();
  const { strategy } = props;
  const bt = useBacktestRun({
    strategyId: strategy.id,
    strategyTimeframe: props.timeframe,
    disableRun: props.disableRun,
    latestBacktest: props.latestBacktest,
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

  // Default the records column to whichever run actually has data.
  const recordsTab: RecordsTab = records ?? (paper.session ? "paper" : "backtest");
  const chartSource = recordsTab === "paper" ? "paper" : "backtest";

  const split = bt.split as SplitLike | null;
  const verdict = bt.metrics ? verdictFor(split, bt.splitUnavailable) : null;
  const s = paper.session;
  const stage: Stage = paper.isRunning ? "Paper" : bt.metrics || s ? "Backtested" : "Draft";
  const mapping = INSTRUMENT_MAP[strategy.instrument];
  const coin = strategy.instrument.charAt(0).toUpperCase();

  const stats: Stat[] = [{ label: "Market", value: `${strategy.instrument} · ${props.timeframe}`, tip: `${mapping?.exchange ?? ""} perpetual, ${props.timeframe} bars` }];
  if (s && isNum(s.equity)) {
    const pnl = s.equity - props.initialCapital;
    stats.push({ label: "Equity", value: fmtUsd(s.equity), tip: "Paper session equity" });
    stats.push({ label: "Net P&L", value: `${fmtUsd(pnl, 2, true)} / ${fmtPct((pnl / props.initialCapital) * 100)}`, color: toneOf(pnl), tip: `On ${fmtUsd(props.initialCapital, 0)} starting capital, paper session` });
  } else if (bt.metrics) {
    stats.push({ label: "Return", value: fmtPct(bt.metrics.totalReturnPct), color: toneOf(bt.metrics.totalReturnPct), tip: "Last backtest, full period" });
    stats.push({ label: "Net P&L", value: fmtUsd(bt.metrics.netPnl, 2, true), color: toneOf(bt.metrics.netPnl), tip: `On ${fmtUsd(props.initialCapital, 0)} starting capital` });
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
        />
        {props.banners}
        <div className="flex min-h-[300px] flex-1 flex-wrap gap-1 md:flex-nowrap">
          <ChartPanel bt={bt} paper={paper} source={chartSource} instrument={strategy.instrument} exchangeLabel={mapping?.exchange === "hyperliquid" ? "Hyperliquid" : mapping?.exchange === "bybit" ? "Bybit" : "Binance"} />
          <RecordsColumn bt={bt} paper={paper} tab={recordsTab} onTab={setRecords} />
        </div>
        <ResultsDock
          bt={bt}
          paper={paper}
          tab={dock}
          onTab={setDock}
          onEditSplit={() => setPanel("setup")}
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
        ai={props.ai(bt.runOptions, !bt.canRun || paper.isRunning)}
        graph={props.graph}
        pythonCode={props.pythonCode}
        onOpenGraph={props.onOpenGraph}
        onOpenPython={props.onOpenPython}
        bt={bt}
        paper={paper}
        attached={props.attached}
        onCreateIndicator={props.onCreateIndicator}
        instrument={strategy.instrument}
        timeframe={props.timeframe}
        timeframeLocked={props.timeframeLocked}
        onTimeframe={props.onTimeframe}
        initialCapital={props.initialCapital}
        feeBps={props.feeBps}
        onShowPaper={() => { setDock("paper"); setRecords("paper"); }}
      />
    </div>
  );
}
