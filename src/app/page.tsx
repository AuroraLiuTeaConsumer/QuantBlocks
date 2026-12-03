"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import type { EnrichedStrategy } from "@/lib/portfolio/types";
import { fmtPct, fmtUsd, fmtNum, fmtShortDate } from "@/lib/format";
import { StrategyTable } from "@/components/portfolio/StrategyTable";
import { stageOf } from "@/components/portfolio/stage";

type ChartWindow = "24H" | "7D" | "30D" | "All";
type ChartTab = "equity" | "pnl" | "drawdown";

function Card({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg bg-surface p-3 md:p-4">
      <div className="truncate text-[12px] text-ink-3">{label}</div>
      {children}
    </div>
  );
}

function EquityArea({ data, tab }: { data: number[]; tab: ChartTab }) {
  const W = 700;
  const H = 230;
  const series = useMemo(() => {
    if (tab === "pnl") return data.map((v) => v - (data[0] ?? 0));
    if (tab === "drawdown") {
      let peak = -Infinity;
      return data.map((v) => {
        peak = Math.max(peak, v);
        return peak > 0 ? -((peak - v) / peak) * 100 : 0;
      });
    }
    return data;
  }, [data, tab]);
  const lo = Math.min(...series);
  const hi = Math.max(...series);
  const span = hi - lo || 1;
  const pts = series.map((v, i) => [(i / Math.max(1, series.length - 1)) * W, H - 4 - ((v - lo) / span) * (H - 8)]);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join("");
  const up = tab === "drawdown" ? false : series[series.length - 1] >= series[0];
  const stroke = up ? "#199670" : "#d75c75";
  return (
    <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" className="block">
      <path d={`M0 ${H / 4}H${W}M0 ${H / 2}H${W}M0 ${(3 * H) / 4}H${W}`} stroke="#e9eeee" />
      <path d={`${line}L${W} ${H}L0 ${H}Z`} fill={stroke} fillOpacity={0.08} />
      <path d={line} fill="none" stroke={stroke} strokeWidth={2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export default function Home() {
  const { lang } = useLang();
  const tr = useUITranslation();
  const [strategies, setStrategies] = useState<EnrichedStrategy[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [chartWindow, setChartWindow] = useState<ChartWindow>("30D");
  const [chartTab, setChartTab] = useState<ChartTab>("equity");
  const [equity, setEquity] = useState<{ points: number[]; from?: string; asOf: string } | null>(null);
  const [historyStatus, setHistoryStatus] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    fetch("/api/strategies")
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText))))
      .then(setStrategies)
      .catch(() => setLoadError("Failed to load strategies"));
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setHistoryStatus("loading");
    fetch(`/api/portfolio/equity?window=${chartWindow}`, { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.statusText))))
      .then((d: { points: number[]; from?: string; asOf: string; hasHistory?: boolean; historyAvailable?: boolean }) => {
        setEquity({ points: d.hasHistory === false ? [] : d.points, from: d.from, asOf: d.asOf });
        setHistoryStatus(d.historyAvailable === false ? "error" : "ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) setHistoryStatus("error");
      });
    return () => controller.abort();
  }, [chartWindow]);

  const list = useMemo(() => strategies ?? [], [strategies]);
  const paper = list.filter((s) => s.status === "launched");
  const paperEquity = paper.reduce((s, x) => s + (x.equity ?? 0), 0);
  const allocated = paper.reduce((s, x) => s + (x.allocated ?? 0), 0);
  const pnl = paperEquity - allocated;
  const worst = paper.reduce<EnrichedStrategy | null>((w, x) => (!w || x.maxDd > w.maxDd ? x : w), null);
  const counts = { Draft: 0, Backtested: 0, Paper: 0, Live: 0 };
  for (const s of list) counts[stageOf(s)] += 1;
  const total = Math.max(1, list.length);

  const alerts = useMemo(() => {
    const out: Array<{ id: string; href: string; title: string; body: string; bg: string; dot: string }> = [];
    for (const s of list) {
      if (s.oos?.level === "fail") {
        out.push({ id: s.id, href: `/strategies/${s.id}`, title: tr("{name} fails out-of-sample", { name: s.name }), body: tr("Out-of-sample Sharpe {a} vs {b} in-sample. Re-test before paper trading.", { a: fmtNum(s.oos.oosSharpe), b: fmtNum(s.oos.isSharpe) }), bg: "var(--red-bg)", dot: "var(--red-mark)" });
      } else if (s.oos?.level === "warn") {
        out.push({ id: s.id, href: `/strategies/${s.id}`, title: tr("{name} may be overfit", { name: s.name }), body: tr("{stat}. Re-test before trusting the results.", { stat: tr(s.oos.stat) }), bg: "var(--sage-bg)", dot: "var(--sage-dot)" });
      }
      if (s.language === "cross_market" && s.universeLabel?.includes("all stored") && s.status !== "draft") {
        out.push({ id: `${s.id}-u`, href: `/strategies/${s.id}`, title: tr("{name}: survivors-only universe", { name: s.name }), body: tr("Delisted symbols are excluded, which biases results upward."), bg: "var(--sage-bg)", dot: "var(--sage-dot)" });
      }
    }
    const drafts = list.filter((s) => s.status === "draft");
    if (drafts.length) out.push({ id: "drafts", href: "/strategies?stage=Draft", title: tr("{n} drafts never backtested", { n: drafts.length }), body: drafts.slice(0, 3).map((d) => d.name).join(", "), bg: "var(--surface-2)", dot: "var(--text-3)" });
    if (paper.length) out.push({ id: "paper", href: "/strategies?stage=Paper", title: tr("Paper sessions replay history"), body: tr("{n} running session(s) replay stored candles, not a live feed.", { n: paper.length }), bg: "var(--sage-bg)", dot: "var(--sage-dot)" });
    return out.slice(0, 4);
  }, [list, paper.length, tr]);

  const sorted = [...list].sort((a, b) => {
    const rank = { launched: 0, testing: 1, draft: 2 } as const;
    return rank[a.status] - rank[b.status] || b.updatedAt.localeCompare(a.updatedAt);
  });
  const chartReady = historyStatus === "ready" && (equity?.points.length ?? 0) > 1;

  return (
    <main className="desk-page flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="hidden md:block">
          <h1 className="desk-title">{tr("Portfolio")}</h1>
          <p className="mt-1 text-[12.5px] text-ink-2">{tr("Paper-traded and backtested results. No live capital is deployed yet.")}</p>
        </div>
        <div role="group" aria-label={tr("Period")} className="flex gap-0.5 rounded-lg bg-secondary p-[3px]">
          {(["24H", "7D", "30D", "All"] as const).map((w) => (
            <button key={w} type="button" aria-pressed={chartWindow === w} onClick={() => setChartWindow(w)} className="desk-range">{tr(w)}</button>
          ))}
        </div>
      </div>

      <section aria-label={tr("Summary")} className="grid grid-cols-2 gap-2 md:gap-3 lg:grid-cols-4">
        <Card label={tr("Paper equity")}>
          <div className="mt-1.5 text-[19px] md:text-[26px]">{paper.length ? fmtUsd(paperEquity) : "—"}</div>
          {paper.length > 0 && (
            <div className="mt-1 flex items-center gap-2 text-[12px]" style={{ color: pnl >= 0 ? "var(--green)" : "var(--red)" }}>
              {fmtUsd(pnl, 2, true)}
              <span className="rounded px-1.5 py-px" style={{ background: pnl >= 0 ? "var(--green-bg)" : "var(--red-bg)" }}>{fmtPct(allocated ? (pnl / allocated) * 100 : 0)}</span>
            </div>
          )}
        </Card>
        <Card label={tr("Capital in paper sessions")}>
          <div className="mt-1.5 text-[19px] md:text-[26px]">{paper.length ? fmtUsd(allocated, 0) : "—"}</div>
          <div className="mt-1 text-[12px] text-ink-2">{tr("{n} session(s) running", { n: paper.length })}</div>
        </Card>
        <Card label={tr("Max drawdown (paper)")}>
          <div className="mt-1.5 text-[19px] md:text-[26px] text-loss">{worst ? fmtPct(-Math.abs(worst.maxDd)) : "—"}</div>
          <div className="mt-1 truncate text-[12px] text-ink-2">{worst?.name ?? tr("No paper sessions")}</div>
        </Card>
        <Card label={tr("Pipeline")}>
          <div className="mt-2.5 flex h-2 gap-0.5 overflow-hidden rounded">
            {counts.Draft > 0 && <span style={{ flex: counts.Draft / total, background: "#a8b0b0" }} />}
            {counts.Backtested > 0 && <span style={{ flex: counts.Backtested / total, background: "#697270" }} />}
            {counts.Paper > 0 && <span style={{ flex: counts.Paper / total, background: "var(--sage)" }} />}
            {counts.Live > 0 && <span style={{ flex: counts.Live / total, background: "var(--accent)" }} />}
          </div>
          <div className="mt-2.5 flex flex-wrap gap-3 text-[12px] text-ink-2">
            {(Object.keys(counts) as Array<keyof typeof counts>).map((k) => (
              <span key={k}><span className="text-ink-1">{counts[k]}</span> {tr(k)}</span>
            ))}
          </div>
        </Card>
      </section>

      <div className="flex flex-wrap gap-3">
        <section aria-label={tr("Equity")} className="min-w-0 flex-[2_1_340px] rounded-lg bg-surface p-3 md:p-4">
          <div className="-mt-1 mb-3 flex items-center gap-4 border-b border-line-hair">
            {([["equity", "Equity"], ["pnl", "P&L"], ["drawdown", "Drawdown"]] as const).map(([id, l]) => (
              <button key={id} type="button" aria-selected={chartTab === id} role="tab" onClick={() => setChartTab(id)} className="hl-tab pb-2.5 pt-1.5">{tr(l)}</button>
            ))}
            <span className="ml-auto hidden text-[12px] text-ink-3 sm:inline">{tr("Paper sessions only · backtests excluded")}</span>
          </div>
          {chartReady ? (
            <>
              <EquityArea data={equity!.points} tab={chartTab} />
              <div className="mt-1 flex justify-between text-[12px] text-ink-2">
                <span>{fmtShortDate(equity!.from, lang)}</span>
                <span>{fmtShortDate(equity!.asOf, lang)}</span>
              </div>
            </>
          ) : (
            <div className="flex h-[230px] items-center justify-center text-[12.5px] text-ink-3">
              {tr(historyStatus === "loading" ? "Loading equity…" : historyStatus === "error" ? "Equity history is unavailable." : "No paper equity in this period.")}
            </div>
          )}
        </section>
        <section aria-label={tr("Needs attention")} className="flex min-w-0 flex-[1_1_300px] flex-col gap-2.5 rounded-lg bg-surface p-3 md:p-4">
          <h2 className="text-[14px] font-medium">{tr("Needs attention")}</h2>
          {strategies && alerts.length === 0 && <div className="text-[12.5px] text-ink-3">{tr("Nothing needs attention.")}</div>}
          {alerts.map((a) => (
            <Link key={a.id} href={a.href} className="flex gap-2.5 rounded-lg p-2.5 text-ink-1" style={{ background: a.bg }}>
              <span className="mt-[5px] h-2 w-2 shrink-0 rounded-full" style={{ background: a.dot }} />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-[12.5px]">{a.title}</span>
                <span className="text-[12px] leading-[1.45] text-ink-2">{a.body}</span>
              </span>
            </Link>
          ))}
        </section>
      </div>

      <section aria-label={tr("Strategies")} className="overflow-hidden rounded-lg bg-surface">
        <div className="flex items-center justify-between px-4 py-3.5">
          <h2 className="text-[14px] font-medium">{tr("Strategies")}</h2>
          <Link href="/strategies" className="text-[12.5px] text-accent-ink">{tr("View all →")}</Link>
        </div>
        {strategies ? (
          <StrategyTable rows={sorted.slice(0, 6)} compact />
        ) : (
          <p className="p-6 text-center text-ink-3">{tr(loadError ?? "Loading…")}</p>
        )}
        {strategies && strategies.length === 0 && <p className="p-6 text-center text-ink-3">{tr("No strategies yet.")}</p>}
      </section>
    </main>
  );
}
