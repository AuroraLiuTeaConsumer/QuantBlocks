"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { BacktestController } from "./useBacktestRun";
import type { PaperController } from "./usePaperSession";
import type { TradeLocation } from "./HistoryChart";
import { LiveFillRows } from "./LiveFillRows";
import { TabBar, EmptyState, Chevron } from "./ui";
import { fmtCompactTime, fmtPrice, fmtUsd, fmtInt, fmtNum, fmtPct, isNum } from "./format";
import { paramList, splitRule } from "@/lib/indicators/names";
import { EXIT_KIND_LABEL, isTradeDetails, type TradeDetails, type TradeFill } from "@/lib/backtest/trade-details";

export type RecordsTab = "backtest" | "paper" | "live";

/** Stable key for a backtest trade, shared with the equity chart's trade picker. */
export function tradeKey(t: { id?: string; exitTime: string | null }, index: number) {
  return t.id ?? `${t.exitTime}-${index}`;
}

type Row = {
  key: string; side: string; entryTime: string; entryPrice: number; time: string; price: number | null; pnl: number; qty: number;
  reasonOpen?: unknown; reasonClose?: unknown; details?: TradeDetails;
  /** Staged-exit fills of a paper trade (backtest trades carry them in details). */
  fills?: TradeFill[] | null;
};
type Filter = "all" | "wins" | "losses";

const FILTER_LABEL: Record<Filter, string> = { all: "All trades", wins: "Winners", losses: "Losers" };

/** Legacy reason strings look like "open_position(n6) · 2×" or "close_position(n10)". */
function legacyReason(reason: unknown): string | null {
  if (typeof reason !== "string" || !reason || reason === "N/A") return null;
  if (reason === "end_of_backtest") return "End of backtest";
  if (reason === "signal") return "Exit rule";
  return reason.replace(/^open_position\((.*?)\)/, "Entry node $1").replace(/^close_position\((.*?)\)/, "Exit node $1");
}

function pctFrom(entry: number, level: number | null | undefined, side: string) {
  if (level == null || !Number.isFinite(level) || !entry) return null;
  return ((level - entry) / entry) * 100 * (side === "short" ? -1 : 1);
}

function Detail({ label, children, color }: { label: string; children: ReactNode; color?: string }) {
  return (
    <div className="grid grid-cols-[92px_1fr] gap-2 py-[3px]">
      <span className="text-ink-3">{label}</span>
      <span className="min-w-0 break-words text-right" style={{ color }}>{children}</span>
    </div>
  );
}

export function TradeDetail({ row, locate }: { row: Row; locate: (l: TradeLocation) => void }) {
  const tr = useUITranslation();
  const words = (text: string) => tr(text).replace(/\b(?:price[. ](?:open|high|low|close)|Price (?:open|high|low|close)|crosses above|crosses below|bullish crossover|bearish crossover|AND|OR|NOT|Volume|volume|default)\b/g, token => tr(token));
  // Indicators read by their short name; parameters stay on hover, with up
  // to two values shown quietly so "SMA (50) crosses above SMA (200)" stays clear.
  const ruleText = (rule: string): ReactNode => splitRule(rule).map((p, i) => {
    if (p.kind === "text") return <span key={i}>{words(p.text)}</span>;
    const translated = tr(p.name);
    const tip = p.params.length ? `${translated} (${paramList(p.params, tr).replaceAll(" · ", ", ")})` : undefined;
    return (
      <span key={i} title={tip} className={p.params.length > 2 ? "hl-tip" : undefined}>
        {translated}
        {p.params.length > 0 && p.params.length <= 2 && <span className="text-ink-3"> ({p.params.map(([, v]) => tr(v)).join(", ")})</span>}
      </span>
    );
  });
  const d = row.details;
  const long = row.side !== "short";
  const level = (price: number | null | undefined, kind: "stop" | "target") => {
    const pct = pctFrom(row.entryPrice, price, row.side);
    if (price == null) return <span className="text-ink-3">{tr(kind === "stop" ? "None" : "None")}</span>;
    return <>{fmtPrice(price)} <span className="text-ink-3">({fmtPct(pct, 2)})</span></>;
  };
  const exitKind = d ? tr(EXIT_KIND_LABEL[d.exit.kind]) : tr(legacyReason(row.reasonClose) ?? "—");
  const ret = d?.margin ? (row.pnl / d.margin) * 100 : null;
  const staged = d?.fills ?? row.fills;
  const fills = staged && staged.length > 1 ? staged : null;
  const movedStop = d && d.exitSlPrice != null && d.slPrice != null && Math.abs(d.exitSlPrice - d.slPrice) > 1e-9;
  return (
    <div className="relative flex flex-col border-b border-line-hair bg-surface-alt px-2.5 pb-2 pt-1.5 text-[12px]" onClick={(e) => e.stopPropagation()}>
      <div className="flex items-center justify-between pb-1">
        <span className="font-medium" style={{ color: long ? "var(--green)" : "var(--red)" }}>{tr(long ? "Long" : "Short")} {fmtNum(row.qty, 4)}</span>
        <span className="flex gap-2 text-accent-ink">
          <button type="button" onClick={() => locate({ time: row.entryTime, price: row.entryPrice, side: row.side, label: "Entry" })}>{tr("Show entry")}</button>
          <button type="button" onClick={() => locate({ time: row.time, price: row.price, side: row.side, label: "Exit" })}>{tr("Show exit")}</button>
        </span>
      </div>
      <div className="mb-1 rounded-md border border-line-hair bg-surface px-2 py-1.5">
        <div className="text-[11px] uppercase tracking-[0.04em] text-ink-3">{tr("Entry")} · {fmtCompactTime(row.entryTime)} @ {fmtPrice(row.entryPrice)}</div>
        <div className="mt-0.5 text-ink-1">{ruleText(d?.entry.rule ?? legacyReason(row.reasonOpen) ?? "Rule not recorded for this run")}</div>
      </div>
      <div className="mb-1 rounded-md border border-line-hair bg-surface px-2 py-1.5">
        <div className="text-[11px] uppercase tracking-[0.04em] text-ink-3">
          {tr("Exit")} · {fmtCompactTime(row.time)} @ {fmtPrice(row.price)}{fills ? <> {tr("avg")}</> : null}
        </div>
        <div className="mt-0.5 text-ink-1">{exitKind}{d?.exit.rule ? <span className="text-ink-2"> · {ruleText(d.exit.rule)}</span> : null}</div>
        {fills && (
          <div className="mt-1 flex flex-col gap-0.5 border-t border-line-hair pt-1">
            {fills.map((f, i) => (
              <div key={i} className="grid grid-cols-[auto_1fr_auto] items-baseline gap-x-2 text-[11.5px]">
                <button type="button" className="text-accent-ink" onClick={() => locate({ time: f.time, price: f.price, side: row.side, label: "Exit" })}>
                  {tr("Fill")} {i + 1}
                </button>
                <span className="min-w-0 truncate text-ink-2">
                  {tr(EXIT_KIND_LABEL[f.kind])} · {fmtCompactTime(f.time)} · {fmtNum(f.qty, 4)} @ {fmtPrice(f.price)}
                </span>
                <span style={{ color: f.pnl >= 0 ? "var(--green)" : "var(--red)" }}>{fmtUsd(f.pnl, 2, true)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <Detail label={tr("Size")}>{fmtNum(row.qty, 4)}{d ? <span className="text-ink-3"> · {fmtUsd(d.notional, 0)}</span> : null}</Detail>
      <Detail label={tr("Leverage")}>
        {d?.leverage != null ? <>{d.leverage}×{d.autoLeverage ? <span className="text-ink-3"> {tr("auto")}</span> : null}{d.margin != null ? <span className="text-ink-3"> · {tr("margin")} {fmtUsd(d.margin, 0)}</span> : null}</> : <span className="text-ink-3">—</span>}
      </Detail>
      <Detail label={tr("Stop loss")} color="var(--red)">{d ? level(d.staged?.stop ?? d.slPrice, "stop") : <span className="text-ink-3">—</span>}</Detail>
      {movedStop && <Detail label={tr("Stop at exit")} color="var(--red)">{level(d!.exitSlPrice, "stop")}</Detail>}
      {d?.equityStop != null && <Detail label={tr("Loss budget stop")} color="var(--red)">{level(d.equityStop, "stop")}</Detail>}
      <Detail label={tr("Take profit")} color="var(--green)">
        {d?.staged ? <>{fmtPrice(d.staged.first)} <span className="text-ink-3">({Math.round(d.staged.firstFraction * 100)}%)</span> → {fmtPrice(d.staged.final)}</> : d ? level(d.tpPrice, "target") : <span className="text-ink-3">—</span>}
      </Detail>
      <Detail label={tr("Net P&L")} color={row.pnl >= 0 ? "var(--green)" : "var(--red)"}>
        {fmtUsd(row.pnl, 2, true)}{ret != null && <span className="text-ink-3"> · {fmtPct(ret, 2)} {tr("on margin")}</span>}
      </Detail>
      {d && <Detail label={tr("Gross / fees")}>{fmtUsd(d.grossPnl, 2, true)} <span className="text-ink-3">/ −{fmtUsd(d.fees, 2)}</span></Detail>}
      {d?.partial && !fills && <div className="pt-1 text-[11.5px] text-ink-3">{tr("Part of a staged exit. Run the backtest again to show the position as one trade.")}</div>}
      {!d && <div className="pt-1 text-[11.5px] text-ink-3">{tr("Run the backtest again to record rules, leverage and stop levels for each trade.")}</div>}
    </div>
  );
}

type Picked = { key: string; n: number } | null;

function TradeRows({ rows, locate, selected }: { rows: Row[]; locate: (l: TradeLocation) => void; selected?: Picked }) {
  const tr = useUITranslation();
  const [open, setOpen] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const max = Math.max(1e-9, ...rows.map((r) => Math.abs(r.pnl)));
  // A trade picked elsewhere (equity chart) opens here and scrolls into view.
  useEffect(() => {
    if (!selected) return;
    setOpen(selected.key);
    requestAnimationFrame(() => listRef.current?.querySelector(`[data-trade="${CSS.escape(selected.key)}"]`)?.scrollIntoView({ block: "nearest" }));
  }, [selected]);
  return (
    <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto">
      {rows.map((r) => {
        const win = r.pnl >= 0;
        const expanded = open === r.key;
        return (
          <div key={r.key} data-trade={r.key}>
            <div
              role="button"
              tabIndex={0}
              aria-expanded={expanded}
              onClick={() => { setOpen(expanded ? null : r.key); if (!expanded) locate({ time: r.entryTime, price: r.entryPrice, side: r.side, label: "Entry" }); }}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); setOpen(expanded ? null : r.key); } }}
              className={`hl-row relative grid cursor-pointer grid-cols-[7.35rem_minmax(0,1fr)_minmax(0,1fr)] gap-x-1.5 px-2.5 py-1 text-[12.5px] ${expanded ? "bg-surface-alt" : ""}`}
            >
              <span
                aria-hidden="true"
                className="absolute bottom-px right-0 top-px"
                style={{ width: `${Math.round((Math.abs(r.pnl) / max) * 100)}%`, background: win ? "var(--green-bg)" : "var(--red-bg)" }}
              />
              <div className="relative flex items-center gap-1">
                <span aria-hidden="true" className="text-ink-3"><Chevron up={expanded} /></span>
                <span className="text-[10.5px]" style={{ color: r.side === "short" ? "var(--red)" : "var(--green)" }}>{tr(r.side === "short" ? "Short" : "Long")}</span>
                <button type="button" className="whitespace-nowrap text-[11.5px] leading-5 tabular-nums" title={tr("Locate exit")} onClick={e => {e.stopPropagation(); locate({time:r.time,price:r.price,side:r.side,label:"Exit"});}}>{fmtCompactTime(r.time)}</button>
              </div>
              <span className="relative text-right" style={{ color: win ? "var(--green)" : "var(--red)" }}>{fmtPrice(r.price)}</span>
              <span className="relative text-right" style={{ color: win ? "var(--green)" : "var(--red)" }}>{fmtUsd(r.pnl, 2, true)}</span>
            </div>
            {expanded && <TradeDetail row={r} locate={locate} />}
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
  onTab, strategyId, locate, selectedKey,
  className = "w-full max-w-[320px] shrink-0 xl:w-[310px]",
}: {
  bt: BacktestController;
  paper: PaperController;
  tab: RecordsTab; strategyId: string; locate: (l: TradeLocation) => void;
  /** A trade picked elsewhere (e.g. on the equity chart) to open and reveal. */
  selectedKey?: Picked;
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
        .map((t, i) => ({ key: tradeKey(t, i), side:t.side, entryTime:t.entryTime,entryPrice:t.entryPrice,time:t.exitTime!, price: t.exitPrice, pnl: t.pnl, qty: t.qty,
          reasonOpen: t.reasonOpen, reasonClose: t.reasonClose, details: isTradeDetails(t.details) ? t.details : undefined })),
    [bt.trades],
  );
  const paperRows = useMemo<Row[]>(
    () =>
      paper.closedTrades
        .slice()
        .sort((a, b) => new Date(b.exitTime!).getTime() - new Date(a.exitTime!).getTime())
        .map((t) => ({ key: t.id, side:t.side, entryTime:t.entryTime,entryPrice:t.entryPrice,time:t.exitTime!, price: t.exitPrice, pnl: t.pnl, qty: t.qty, fills: t.fills })),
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
      <div className="grid shrink-0 grid-cols-[7.35rem_minmax(0,1fr)_minmax(0,1fr)] gap-x-1.5 px-2.5 pb-1 pt-[7px] text-[12px] text-ink-3">
        <span>{tr("Exit time")}</span>
        <span className="text-right">{tr("Exit price")}</span>
        <span className="text-right">{tr("P&L")}</span>
      </div>
      {hasOpen && (
        <div className="mb-0.5 grid shrink-0 grid-cols-[7.35rem_minmax(0,1fr)_minmax(0,1fr)] gap-x-1.5 items-center bg-sage-bg px-2.5 py-1.5 text-[12.5px]">
          <button type="button" title={tr("Locate entry")} onClick={() => {const t=paper.trades.find(t=>!t.exitTime); if(t) locate({time:t.entryTime, price:t.entryPrice,side:t.side,label:"Entry"});}} className="text-left text-sage-ink">● {tr(pos!.side === "long" ? "Long" : "Short")} {fmtNum(pos!.qty, 4)}</button>
          <span className="text-right">{fmtPrice(pos!.entryPrice)}</span>
          <span className="text-right" style={{ color: isNum(s?.unrealizedPnl) && s!.unrealizedPnl < 0 ? "var(--red)" : "var(--green)" }}>{fmtUsd(s?.unrealizedPnl, 2, true)}</span>
        </div>
      )}
      {empty ? <EmptyState title={tr(empty.title)} body={tr(empty.body)} /> : <TradeRows rows={rows} locate={locate} selected={tab === "backtest" ? selectedKey : null} />}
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
