"use client";

import { useMemo, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { BacktestController } from "./useBacktestRun";
import type { PaperController } from "./usePaperSession";
import type { TradeLocation } from "./HistoryChart";
import { LiveFillRows } from "./LiveFillRows";
import { TabBar, EmptyState, Chevron } from "./ui";
import { fmtCompactTime, fmtPrice, fmtUsd, fmtInt, fmtNum, isNum } from "./format";

export type RecordsTab = "backtest" | "paper" | "live";

type Row = { key: string; side: string; entryTime: string; entryPrice: number; time: string; price: number | null; pnl: number };
type Filter = "all" | "wins" | "losses";

const FILTER_LABEL: Record<Filter, string> = { all: "All trades", wins: "Winners", losses: "Losers" };

function TradeRows({ rows, locate }: { rows: Row[]; locate: (l: TradeLocation) => void }) {
  const tr = useUITranslation();
  const max = Math.max(1e-9, ...rows.map((r) => Math.abs(r.pnl)));
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {rows.map((r) => {
        const win = r.pnl >= 0;
        return (
          <div key={r.key} onClick={() => locate({time:r.time,price:r.price,side:r.side,label:"Exit"})} className="hl-row relative grid cursor-pointer grid-cols-[1.1fr_1fr_1fr] px-2.5 py-1 text-[12.5px]">
            <span
              aria-hidden="true"
              className="absolute bottom-px right-0 top-px"
              style={{ width: `${Math.round((Math.abs(r.pnl) / max) * 100)}%`, background: win ? "var(--green-bg)" : "var(--red-bg)" }}
            />
            <div className="relative flex gap-1">
              <button type="button" title={tr("Locate entry")} aria-label={tr("Locate entry")} onClick={e => {e.stopPropagation(); locate({time:r.entryTime,price:r.entryPrice,side:r.side,label:"Entry"});}}>↗</button>
              <button type="button" title={tr("Locate exit")} onClick={e => {e.stopPropagation(); locate({time:r.time,price:r.price,side:r.side,label:"Exit"});}}>{fmtCompactTime(r.time)}</button>
            </div>
            <span className="relative text-right" style={{ color: win ? "var(--green)" : "var(--red)" }}>{fmtPrice(r.price)}</span>
            <span className="relative text-right" style={{ color: win ? "var(--green)" : "var(--red)" }}>{fmtUsd(r.pnl, 2, true)}</span>
          </div>
        );
      })}
    </div>
  );
}

export function RecordsColumn({
  bt,
  paper,
  tab,
  onTab, strategyId, locate,
  className = "w-full max-w-[300px] shrink-0 xl:w-[290px]",
}: {
  bt: BacktestController;
  paper: PaperController;
  tab: RecordsTab; strategyId: string; locate: (l: TradeLocation) => void;
  onTab: (t: RecordsTab) => void;
  /** Width classes; the phone layout passes a full-width override. */
  className?: string;
}) {
  const tr = useUITranslation();
  const [filter, setFilter] = useState<Filter>("all");
  const [filterOpen, setFilterOpen] = useState(false);

  const btRows = useMemo<Row[]>(
    () =>
      bt.trades
        .filter((t) => t.exitTime)
        .sort((a, b) => new Date(b.exitTime!).getTime() - new Date(a.exitTime!).getTime())
        .map((t, i) => ({ key: t.id ?? `${t.exitTime}-${i}`, side:t.side, entryTime:t.entryTime,entryPrice:t.entryPrice,time:t.exitTime!, price: t.exitPrice, pnl: t.pnl })),
    [bt.trades],
  );
  const paperRows = useMemo<Row[]>(
    () =>
      paper.closedTrades
        .slice()
        .sort((a, b) => new Date(b.exitTime!).getTime() - new Date(a.exitTime!).getTime())
        .map((t) => ({ key: t.id, side:t.side, entryTime:t.entryTime,entryPrice:t.entryPrice,time:t.exitTime!, price: t.exitPrice, pnl: t.pnl })),
    [paper.closedTrades],
  );

  const source = tab === "backtest" ? btRows : tab === "paper" ? paperRows : [];
  const rows = source.filter((r) => (filter === "all" ? true : filter === "wins" ? r.pnl >= 0 : r.pnl < 0));
  const wins = source.filter((r) => r.pnl > 0).length;
  const winPct = source.length ? `${Math.round((wins / source.length) * 100)}%` : "—";
  const net = source.reduce((s, r) => s + r.pnl, 0);
  const pf = bt.metrics?.profitFactor;

  const s = paper.session;
  const pos = s?.position;
  const hasOpen = tab === "paper" && !!pos?.side && !!pos.qty;

  const summary: Array<[string, string, string?]> =
    tab === "backtest"
      ? [["Win", winPct], ["Trades", fmtInt(source.length)], ["PF", pf === null ? "∞" : fmtNum(pf)]]
      : tab === "paper"
        ? [["Win", winPct], ["Avg", source.length ? fmtUsd(net / source.length, 2, true) : "—", net >= 0 ? "var(--green)" : "var(--red)"], ["Net", source.length ? fmtUsd(net, 2, true) : "—", net >= 0 ? "var(--green)" : "var(--red)"]]
        : [];

  let empty: { title: string; body: string } | null = null;
  if (tab === "backtest" && bt.status === "running") empty = { title: "Running backtest…", body: "Trades appear when the run finishes." };
  else if (tab === "backtest" && !bt.metrics) empty = { title: "No backtest yet", body: "Run a backtest to list its trades here." };
  else if (tab === "backtest" && source.length === 0) empty = { title: "No trades in this run", body: "The entry rules never fired in the selected period." };
  else if (tab === "paper" && !s) empty = { title: "Paper not started", body: "Start a paper session from the right panel to replay this strategy forward." };
  else if (tab === "paper" && source.length === 0 && !hasOpen) empty = { title: "No closed trades yet", body: "Closed paper trades appear here as the replay runs." };

  return (
    <section aria-label={tr("Trade records")} className={`hl-panel flex min-h-0 flex-col overflow-hidden ${className}`}>
      <TabBar
        stretch
        label={tr("Trade records")}
        value={tab}
        onChange={onTab}
        tabs={[
          { id: "backtest", label: tr("Backtest") },
          { id: "paper", label: tr("Paper") },
          { id: "live", label: tr("Live") },
        ]}
      />
      {tab === "live" ? <LiveFillRows strategyId={strategyId} locate={locate}/> : <>
      <div className="relative flex h-[38px] shrink-0 items-center justify-between border-b border-line-hair px-2.5 text-[12.5px]">
        <button type="button" onClick={() => setFilterOpen((o) => !o)} onBlur={() => setTimeout(() => setFilterOpen(false), 120)} aria-expanded={filterOpen} className="flex items-center gap-1 text-ink-1">
          {tr(FILTER_LABEL[filter])}
          <Chevron up={filterOpen} />
        </button>
        <span className="text-ink-3">{tr("{count} trades", { count: source.length })}</span>
        {filterOpen && (
          <div className="absolute left-2 top-9 z-20 w-[140px] rounded-lg border border-line bg-surface py-1 shadow-[0_8px_24px_rgba(4,6,12,0.12)]">
            {(Object.keys(FILTER_LABEL) as Filter[]).map((f) => (
              <button key={f} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { setFilter(f); setFilterOpen(false); }} className={`block w-full px-3 py-1.5 text-left hover:bg-surface-alt ${f === filter ? "text-accent-ink" : ""}`}>
                {tr(FILTER_LABEL[f])}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="grid shrink-0 grid-cols-[1.1fr_1fr_1fr] px-2.5 pb-1 pt-[7px] text-[12px] text-ink-3">
        <span>{tr("Exit time")}</span>
        <span className="text-right">{tr("Exit price")}</span>
        <span className="text-right">{tr("P&L")}</span>
      </div>
      {hasOpen && (
        <div className="mb-0.5 grid shrink-0 grid-cols-[1.1fr_1fr_1fr] items-center bg-sage-bg px-2.5 py-1.5 text-[12.5px]">
          <button type="button" title={tr("Locate entry")} onClick={() => {const t=paper.trades.find(t=>!t.exitTime); if(t) locate({time:t.entryTime, price:t.entryPrice,side:t.side,label:"Entry"});}} className="text-left text-sage-ink">● {tr(pos!.side === "long" ? "Long" : "Short")} {fmtNum(pos!.qty, 4)}</button>
          <span className="text-right">{fmtPrice(pos!.entryPrice)}</span>
          <span className="text-right" style={{ color: isNum(s?.unrealizedPnl) && s!.unrealizedPnl < 0 ? "var(--red)" : "var(--green)" }}>{fmtUsd(s?.unrealizedPnl, 2, true)}</span>
        </div>
      )}
      {empty ? <EmptyState title={tr(empty.title)} body={tr(empty.body)} /> : <TradeRows rows={rows} locate={locate} />}
      <div className="flex shrink-0 justify-between bg-surface-alt px-2.5 py-[7px] text-[12.5px]">
        {summary.map(([k, v, c]) => (
          <span key={k}>
            <span className="text-ink-3">{tr(k)}</span> <span style={{ color: c }}>{v}</span>
          </span>
        ))}
      </div>
      </>}
    </section>
  );
}
