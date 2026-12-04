"use client";

import { useMemo, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { BacktestController } from "./useBacktestRun";
import type { PaperController } from "./usePaperSession";
import { EquitySplitChart, type EquityTrade } from "./EquitySplitChart";
import { tradeKey } from "./RecordsColumn";
import { compareRows, verdictFor, VERDICT_STYLE, type SplitLike } from "./overfit";
import { TabBar, KV, Chevron, EmptyState } from "./ui";
import { fmtDate, fmtPct, fmtUsd, fmtNum, fmtInt, fmtPrice, toneOf, isNum, fmtCompactTime } from "./format";

export type DockTab = "performance" | "positions" | "paper" | "logs";

type LogLine = { t: string; event: string; color: string; detail: string };

export function OverfitChip({ split, unavailable }: { split: SplitLike | null; unavailable: string | null }) {
  const tr = useUITranslation();
  const [open, setOpen] = useState(false);
  const v = verdictFor(split, unavailable);
  const s = VERDICT_STYLE[v.level];
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        <span className="inline-flex h-6 items-center gap-1.5 rounded-md px-2.5 text-[12.5px]" style={{ background: s.bg, color: s.fg }}>
          {s.icon} {tr(v.short)}
        </span>
        <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex items-center gap-[3px] text-[12px] text-ink-3 hover:text-ink-1">
          {tr(open ? "Hide" : "Why")}
          <Chevron up={open} />
        </button>
      </div>
      {open && <div className="text-[12px] leading-[1.5] text-ink-2">{tr(v.title)}. {tr(v.body)}</div>}
    </div>
  );
}

export function SplitTable({ split }: { split: SplitLike }) {
  const tr = useUITranslation();
  const rows = useMemo(() => compareRows(split), [split]);
  return (
          <div role="table" aria-label={tr("In-sample vs out-of-sample")} className="flex flex-col">
      <div role="row" className="grid grid-cols-[1.3fr_1fr_1fr_0.9fr] border-b border-line-hair py-[3px] text-[12px] text-ink-3">
        <span role="columnheader">{tr("Metric")}</span>
        <span role="columnheader" className="text-right">{tr("In-sample")}</span>
        <span role="columnheader" className="text-right text-ink-1">{tr("Out-of-sample")}</span>
        <span role="columnheader" className="text-right">{tr("Change")}</span>
      </div>
      {rows.map((r) => (
        <div role="row" key={r.key} className="hl-row grid grid-cols-[1.3fr_1fr_1fr_0.9fr] py-[3px] text-[12.5px]">
          <span role="cell" className="hl-tip justify-self-start text-ink-3" title={tr(r.tip)}>{tr(r.label)}</span>
          <span role="cell" className="text-right text-ink-2">{r.is}</span>
          <span role="cell" className="text-right">{r.oos}</span>
          <span role="cell" className="text-right" style={{ color: r.tone === "worse" ? "var(--red)" : r.tone === "better" ? "var(--green)" : "var(--text-2)" }}>{r.change}</span>
        </div>
      ))}
    </div>
  );
}

function Performance({ bt, onEditSplit, onPickEquity }: { bt: BacktestController; onEditSplit: () => void; onPickEquity?: (timeIso: string, trade: EquityTrade | null) => void }) {
  const tr = useUITranslation();
  const equityTrades = useMemo<EquityTrade[]>(
    () => bt.trades.map((t, i) => ({ key: tradeKey(t, i), side: t.side, entryTime: t.entryTime, exitTime: t.exitTime, entryPrice: t.entryPrice, exitPrice: t.exitPrice, pnl: t.pnl })),
    [bt.trades],
  );
  const split = bt.split as SplitLike | null;
  const benchmark = useMemo(() => (bt.bars ?? []).map((b) => ({ time: b.time, value: b.close })), [bt.bars]);
  const m = bt.metrics ?? {};

  if (bt.status === "running") {
    return <EmptyState title={tr("Running backtest…")} body={tr("Simulating the strategy on stored candles, then scoring in-sample and out-of-sample separately.")} />;
  }
  if (!bt.metrics) {
    return (
      <EmptyState
        title={tr(bt.status === "error" ? "Backtest failed" : "No backtest yet")}
        body={bt.error ? <span className="text-loss">{tr(bt.error)}</span> : tr("Run a backtest to compare in-sample and out-of-sample results.")}
        action={<button type="button" onClick={() => void bt.run()} disabled={!bt.canRun} className="hl-btn-primary h-8 px-4">{tr("Run backtest")}</button>}
      />
    );
  }
  const trainPct = Math.round((split?.trainFraction ?? bt.trainFraction) * 100);
  return (
    <div className="flex flex-wrap gap-6 overflow-y-auto px-4 pb-2 pt-2.5">
      <div className="min-w-0 flex-[1_1_360px]">
        <EquitySplitChart equity={bt.equityCurve} benchmark={benchmark} splitTime={split?.splitTime} benchLabel={tr("Buy & hold")} trades={equityTrades} onPick={onPickEquity} />
      </div>
      <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-1.5">
        <OverfitChip split={split} unavailable={bt.splitUnavailable} />
        {split ? (
          <SplitTable split={split} />
        ) : (
          <div className="flex flex-col">
            <KV k={tr("Return")} v={fmtPct(m.totalReturnPct)} color={toneOf(m.totalReturnPct)} />
            <KV k={tr("Sharpe")} v={fmtNum(m.sharpe)} />
            <KV k={tr("Max drawdown")} v={fmtPct(isNum(m.maxDrawdownPct) ? -Math.abs(m.maxDrawdownPct) : null)} color="var(--red)" />
            <KV k={tr("Trades")} v={fmtInt(m.numberOfTrades)} />
          </div>
        )}
        <div className="flex flex-wrap justify-between gap-2.5 text-[12px] text-ink-3">
          <span>
            {split
              ? tr("Split {a} / {b} by time · each segment starts with full capital", { a: trainPct, b: 100 - trainPct })
              : tr("Full period only")}
          </span>
          <button type="button" onClick={onEditSplit} className="text-accent-ink hover:underline">{tr("Change split →")}</button>
        </div>
      </div>
    </div>
  );
}

function Positions({ paper }: { paper: PaperController }) {
  const tr = useUITranslation();
  const s = paper.session;
  const pos = s?.position;
  if (!s || !pos?.side || !pos.qty) {
    return <EmptyState title={tr("No open positions")} body={tr("Positions from a paper session appear here.")} />;
  }
  const long = pos.side === "long";
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-[12.5px]">
        <thead>
          <tr className="text-left text-ink-3">
            {["Side", "Market", "Size", "Entry / mark", "Unrealised P&L", "Source"].map((h) => (
              <th key={h} className="border-b border-line-hair px-4 py-[9px] font-normal">{tr(h)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr className="hl-row">
            <td className="px-4 py-[7px]" style={{ color: long ? "var(--green)" : "var(--red)" }}>{tr(long ? "Long" : "Short")}</td>
            <td className="px-4 py-[7px]">{s.instrument}</td>
            <td className="px-4 py-[7px]">{fmtNum(pos.qty, 4)}</td>
            <td className="px-4 py-[7px]">{fmtPrice(pos.entryPrice)} / {fmtPrice(s.lastPrice)}</td>
            <td className="px-4 py-[7px]" style={{ color: toneOf(s.unrealizedPnl) }}>{fmtUsd(s.unrealizedPnl, 2, true)}</td>
            <td className="px-4 py-[7px] text-ink-2">{tr("Paper session")}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function PaperSessionTab({ paper, initialCapital }: { paper: PaperController; initialCapital: number }) {
  const tr = useUITranslation();
  const s = paper.session;
  const m = paper.paperMetrics;
  const stateLabel = s?.liquidatedAt ? "Margin liquidation" : paper.restoring
    ? "Checking for a paper session…"
    : paper.isRunning
      ? "Paper session running"
      : paper.status === "stopped"
        ? "Paper session stopped"
        : paper.status === "error"
          ? "Paper session error"
          : "Paper trading not started";
  const kpis: Array<[string, string, string?]> = [
    ["Equity", fmtUsd(s?.equity)],
    ["Initial margin", fmtUsd(s?.account?.initialMargin)],
    ["Available margin", fmtUsd(s?.account?.availableMargin)],
    ["Maintenance margin", fmtUsd(s?.account?.maintenanceMargin)],
    ["Session P&L", fmtUsd(isNum(s?.equity) ? s!.equity - initialCapital : null, 2, true), toneOf(isNum(s?.equity) ? s!.equity - initialCapital : null)],
    ["Unrealised", fmtUsd(s?.unrealizedPnl, 2, true), toneOf(s?.unrealizedPnl)],
    ["Realised", fmtUsd(s?.realizedPnl, 2, true), toneOf(s?.realizedPnl)],
    ["Win rate", isNum(paper.winRate) ? `${(paper.winRate <= 1 ? paper.winRate * 100 : paper.winRate).toFixed(0)}%` : "—"],
    ["Trades", fmtInt(paper.tradeCount)],
    ["Max drawdown", isNum(m?.maxDrawdownPct) ? fmtPct(-Math.abs(m!.maxDrawdownPct)) : "—", "var(--red)"],
    ["Replay cursor", s?.barCursor ? fmtDate(s.barCursor, true) : "—"],
  ];
  return (
    <div className="flex flex-wrap items-start gap-6 overflow-y-auto px-4 py-3.5">
      <div className="flex min-w-[260px] flex-1 flex-col gap-2">
        <div className="flex items-center gap-2 text-[13px] text-sage-ink">
          <span className="h-[7px] w-[7px] rounded-full bg-sage-dot" />
          {tr(stateLabel)}
        </div>
        <div className="text-[12.5px] leading-[1.55] text-ink-2">
          {s?.startedAt
            ? tr("Replaying stored {tf} candles from {date}. Not live capital.", { tf: s.timeframe, date: fmtDate(s.startedAt) })
            : tr("Start a paper session to replay this strategy forward from a date you pick. It replays stored candles, not a live feed.")}
        </div>
        {!paper.isRunning && (
          <div className="flex flex-wrap gap-2">
            <label className="flex flex-col gap-1 text-[12px] text-ink-3">
              {tr("Replay from (UTC)")}
              <input type="date" value={paper.replayFrom} onChange={(e) => paper.setReplayFrom(e.target.value)} className="hl-input h-8 text-[12.5px]" />
            </label>
            <label className="flex flex-col gap-1 text-[12px] text-ink-3">
              {tr("Speed")}
              <select value={paper.replaySpeed} onChange={(e) => paper.setReplaySpeed(e.target.value)} className="hl-input h-8 text-[12.5px]">
                <option value="">{tr("Real time")}</option>
                <option value="10">10×</option>
                <option value="60">60×</option>
                <option value="600">600×</option>
              </select>
            </label>
          </div>
        )}
        <div className="mt-1 flex gap-1.5">
          {paper.isRunning ? (
            <button type="button" onClick={() => void paper.stop()} className="h-8 rounded-lg bg-loss-bg px-3 text-[12.5px] text-loss-ink">{tr("Stop & close positions")}</button>
          ) : (
            <button type="button" onClick={() => void paper.start()} disabled={!paper.canStart} className="hl-btn-sage h-8 px-3 text-[12.5px] disabled:opacity-50">{tr(paper.loading ? "Starting…" : "Start paper session")}</button>
          )}
          {paper.canReset && <button type="button" onClick={() => void paper.reset()} className="hl-btn-secondary h-8 px-3 text-[12.5px]">{tr("Reset")}</button>}
        </div>
        {paper.error && <div className="text-[12px] text-loss">{tr(paper.error)}</div>}
      </div>
      <div className="grid min-w-[300px] flex-[2] grid-cols-2 gap-x-8">
        {kpis.map(([k, v, c]) => <KV key={k} k={tr(k)} v={v} color={c} />)}
      </div>
    </div>
  );
}

function Logs({ lines }: { lines: LogLine[] }) {
  const tr = useUITranslation();
  if (lines.length === 0) return <EmptyState title={tr("Nothing logged yet")} body={tr("Backtest runs, warnings, Python output and paper events appear here.")} />;
  return (
    <div className="overflow-y-auto py-1.5">
      {lines.map((l, i) => (
        <div key={i} className="hl-row grid grid-cols-[150px_120px_1fr] gap-3 px-4 py-1.5 text-[12.5px]">
          <span className="text-ink-3">{l.t}</span>
          <span style={{ color: l.color }}>{tr(l.event)}</span>
          <span className="whitespace-pre-wrap break-words text-ink-2">{l.detail}</span>
        </div>
      ))}
    </div>
  );
}

export function ResultsDock({
  bt,
  paper,
  tab,
  onTab,
  onEditSplit,
  onPickEquity,
  initialCapital,
  compact = false,
}: {
  /** Equity chart click: locate that moment / trade on the market chart. */
  onPickEquity?: (timeIso: string, trade: EquityTrade | null) => void;
  bt: BacktestController;
  paper: PaperController;
  tab: DockTab;
  onTab: (t: DockTab) => void;
  onEditSplit: () => void;
  initialCapital: number;
  /** Phone layout: fills its parent and drops the period/range controls (they live in Setup). */
  compact?: boolean;
}) {
  const tr = useUITranslation();
  const [rangeOpen, setRangeOpen] = useState(false);
  const posCount = paper.session?.position?.side && paper.session.position.qty ? 1 : 0;

  const logs = useMemo<LogLine[]>(() => {
    const out: LogLine[] = [];
    if (bt.error) out.push({ t: fmtDate(bt.runStartedAt, true), event: "Backtest error", color: "var(--red)", detail: bt.error });
    if (bt.metrics) {
      out.push({
        t: fmtDate(bt.runStartedAt, true),
        event: "Backtest done",
        color: "var(--green)",
        detail: `${bt.dataSourceLabel ?? ""}${bt.runCosts ? ` · fees ${bt.runCosts.feeBps ?? "—"} bps · slippage ${bt.runCosts.slippageBps ?? "—"} bps` : ""}`,
      });
    }
    if (bt.splitUnavailable) out.push({ t: fmtDate(bt.runStartedAt, true), event: "No OOS split", color: "var(--sage-ink)", detail: bt.splitUnavailable });
    for (const w of bt.pythonWarnings) out.push({ t: fmtDate(bt.runStartedAt, true), event: "Warning", color: "var(--sage-ink)", detail: w });
    if (bt.pythonStdout) out.push({ t: fmtDate(bt.runStartedAt, true), event: "Python output", color: "var(--text-2)", detail: bt.pythonStdout });
    if (paper.session?.startedAt) out.push({ t: fmtDate(paper.session.startedAt, true), event: "Paper started", color: "var(--sage-ink)", detail: `${paper.session.instrument} · ${paper.session.timeframe}` });
    for (const t of paper.closedTrades.slice(-8).reverse()) {
      out.push({ t: fmtCompactTime(t.exitTime), event: t.pnl >= 0 ? "Paper exit" : "Paper exit (loss)", color: t.pnl >= 0 ? "var(--green)" : "var(--red)", detail: `${t.side} ${fmtNum(t.qty, 4)} @ ${fmtPrice(t.exitPrice)} · ${fmtUsd(t.pnl, 2, true)}` });
    }
    if (paper.error) out.push({ t: "", event: "Paper error", color: "var(--red)", detail: paper.error });
    return out;
  }, [bt.error, bt.metrics, bt.runStartedAt, bt.dataSourceLabel, bt.runCosts, bt.splitUnavailable, bt.pythonWarnings, bt.pythonStdout, paper.session?.startedAt, paper.session?.instrument, paper.session?.timeframe, paper.closedTrades, paper.error]);

  return (
    <section aria-label={tr("Results")} className={compact ? "flex min-h-0 flex-1 flex-col" : "hl-panel flex h-[290px] shrink-0 flex-col"}>
      <TabBar
        className={compact ? "qb-no-scrollbar overflow-x-auto" : ""}
        label={tr("Results")}
        value={tab}
        onChange={onTab}
        tabs={[
          { id: "performance", label: tr("Performance") },
          { id: "positions", label: tr("Positions"), count: `(${posCount})` },
          { id: "paper", label: tr("Paper session") },
          { id: "logs", label: tr("Logs") },
        ]}
      >
        {!compact && <div className="ml-auto flex items-center gap-3.5 pr-2.5 text-[12px] text-ink-2">
          <span className="text-ink-3">{tr("Period")}</span>
          <span>{bt.fromDate} → {bt.toDate}</span>
          <div className="relative">
            <button type="button" onClick={() => setRangeOpen((o) => !o)} aria-expanded={rangeOpen} className="flex items-center gap-1 text-ink-1">{tr("Range")}<Chevron up={rangeOpen} /></button>
            {rangeOpen && (
              <div className="absolute right-0 top-7 z-30 flex w-[260px] flex-col gap-2 rounded-lg border border-line bg-surface p-3 shadow-[0_8px_24px_rgba(4,6,12,0.12)]">
                <label className="flex items-center justify-between gap-2 text-ink-3">{tr("From")}
                  <input type="date" value={bt.fromDate} onChange={(e) => bt.setFromDate(e.target.value)} className="hl-input h-8 w-[150px] text-[12.5px]" />
                </label>
                <label className="flex items-center justify-between gap-2 text-ink-3">{tr("To")}
                  <input type="date" value={bt.toDate} onChange={(e) => bt.setToDate(e.target.value)} className="hl-input h-8 w-[150px] text-[12.5px]" />
                </label>
                <button type="button" disabled={!bt.canRun} onClick={() => { setRangeOpen(false); void bt.run(); }} className="hl-btn-primary h-8">{tr("Run backtest on this range")}</button>
              </div>
            )}
          </div>
        </div>}
      </TabBar>
      <div className={`flex min-h-0 flex-1 flex-col ${compact ? "overflow-y-auto pb-16" : "overflow-hidden"}`}>
        {tab === "performance" && <Performance bt={bt} onEditSplit={onEditSplit} onPickEquity={onPickEquity} />}
        {tab === "positions" && <Positions paper={paper} />}
        {tab === "paper" && <PaperSessionTab paper={paper} initialCapital={initialCapital} />}
        {tab === "logs" && <Logs lines={logs} />}
      </div>
    </section>
  );
}
