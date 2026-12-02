"use client";

import { useUITranslation, useT } from "@/lib/i18n/I18nProvider";
import { useState, useEffect } from "react";
import { GlobalNav } from "@/components/nav/GlobalNav";
import type { EnrichedStrategy } from "@/lib/portfolio/types";
import { fmtUsd, fmtSigned, fmtPct } from "@/components/portfolio/format";
import { AreaChart } from "@/components/portfolio/AreaChart";
import { StratTable } from "@/components/portfolio/StratTable";
import { MarketsGlance } from "@/components/portfolio/MarketsGlance";

const ALLOC_COLORS = ["var(--accent)", "var(--purple)", "var(--green)"];

type ChartTab = "Account Value" | "PnL";
type ChartWindow = "24H" | "7D" | "30D" | "All";

export default function Home() {
  const tr = useUITranslation();
  const t = useT();

  const [chartTab, setChartTab] = useState<ChartTab>("Account Value");
  const [chartWindow, setChartWindow] = useState<ChartWindow>("7D");

  // Real data state
  const [strategies, setStrategies] = useState<EnrichedStrategy[] | null>(null);
  const [equitySeries, setEquitySeries] = useState<number[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Fetch enriched strategies
  useEffect(() => {
    fetch("/api/strategies")
      .then((r) =>
        r.ok
          ? r.json()
          : Promise.reject(new Error(r.statusText || "Failed to load strategies"))
      )
      .then(setStrategies)
      .catch(() => setLoadError("Failed to load strategies"));
  }, []);

  // Fetch equity time-series whenever the window selector changes
  useEffect(() => {
    fetch(`/api/portfolio/equity?window=${chartWindow}`)
      .then((r) =>
        r.ok
          ? r.json()
          : Promise.reject(new Error(r.statusText || "Failed to load equity"))
      )
      .then((d: { points: number[] }) => setEquitySeries(d.points))
      .catch(() => setEquitySeries(null));
  }, [chartWindow]);

  // Derived lists
  const launched = (strategies ?? []).filter((s) => s.status === "launched");
  const testing = (strategies ?? []).filter(
    (s) => s.status === "testing" || s.status === "draft",
  );

  // Chart data
  const rawSeries = equitySeries ?? [];
  const chartData =
    chartTab === "PnL" ? rawSeries.map((v) => v - (rawSeries[0] ?? 0)) : rawSeries;

  // Aggregate portfolio metrics from launched strategies only
  const portfolioValue = launched.reduce((sum, s) => sum + (s.equity ?? 0), 0);
  const totalAllocated = launched.reduce((sum, s) => sum + (s.allocated ?? 0), 0);
  const netPnl = launched.reduce((sum, s) => sum + (s.pnlAbs ?? 0), 0);
  const roi = totalAllocated > 0 ? (netPnl / totalAllocated) * 100 : 0;
  const avgWinRate =
    launched.length > 0
      ? launched.reduce((sum, s) => sum + s.winRate, 0) / launched.length
      : 0;
  const maxDd = launched.reduce((m, s) => Math.max(m, s.maxDd), 0);
  const totalTrades = launched.reduce((sum, s) => sum + (s.trades ?? 0), 0);
  const bestPerformer =
    launched.length > 0
      ? launched.reduce((best, s) =>
          (s.pnlAbs ?? 0) > (best.pnlAbs ?? -Infinity) ? s : best,
        )
      : null;

  const metricRows = [
    {
      label: t("metric.netPnL"),
      value: fmtSigned(netPnl),
      color: netPnl >= 0 ? "var(--green)" : "var(--red)",
    },
    {
      label: t("metric.returnOnCapital"),
      value: fmtPct(roi),
      color: roi >= 0 ? "var(--green)" : "var(--red)",
    },
    { label: t("metric.totalEquity"), value: fmtUsd(portfolioValue) },
    { label: t("metric.maxDrawdown"), value: fmtPct(-maxDd), color: "var(--red)" },
    { label: t("metric.winRate"), value: fmtPct(avgWinRate) },
    { label: t("metric.totalTrades"), value: String(totalTrades) },
    {
      label: t("metric.bestPerformer"),
      value: bestPerformer?.name ?? "—",
      color: "var(--green)",
    },
  ];

  return (
    <>
      <GlobalNav active="home" />
      <main className="max-w-[1240px] mx-auto px-[22px] py-6 pb-14">
        {/* Error banner */}
        {loadError && (
          <div className="border border-loss/30 bg-loss-bg rounded-lg px-4 py-2 text-xs text-loss mb-4">
            {tr(loadError)}
          </div>
        )}

        {/* Heading row */}
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-[22px] font-extrabold tracking-tight text-ink-1">
              {t("portfolio.title")}
            </h1>
            <p className="text-[12.5px] text-ink-2 mt-0.5">
              {t("portfolio.updatedJustNow")}
            </p>
          </div>
        </div>

        {/* Summary band */}
        <div className="grid grid-cols-[300px_1fr] gap-3 mb-7">
          {/* Left col */}
          <div className="flex flex-col gap-3">
            {/* Portfolio Value card */}
            <div className="bg-surface border border-line rounded-xl p-4 shadow-card">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-3 mb-1">
                {t("portfolio.value")}
              </div>
              <div className="text-[28px] font-extrabold text-ink-1 leading-none tracking-tight">
                {fmtUsd(portfolioValue)}
              </div>
              <div
                className={`text-[12px] font-semibold mt-1.5 ${netPnl >= 0 ? "text-profit" : "text-loss"}`}
              >
                {fmtSigned(netPnl)} ({fmtPct(roi)})
              </div>
            </div>

            {/* Capital Allocated card */}
            <div className="bg-surface border border-line rounded-xl p-4 shadow-card">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-3 mb-1">
                {t("portfolio.capitalAllocated")}
              </div>
              <div className="text-[22px] font-extrabold text-ink-1 leading-none tracking-tight">
                {fmtUsd(totalAllocated)}
              </div>
              <div className="text-[11px] text-ink-2 mt-1">
                {launched.length}{" "}
                {t("portfolio.launched").toLowerCase()}{" "}
                {launched.length === 1 ? tr("strategy") : tr("strategies")}
              </div>
              {/* Allocation bar */}
              {launched.length > 0 && (
                <div className="flex h-[6px] rounded-full overflow-hidden gap-px mt-3">
                  {launched.map((s, i) => (
                    <div
                      key={s.id}
                      style={{
                        flex: s.allocated ?? 1,
                        background: ALLOC_COLORS[i % ALLOC_COLORS.length],
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right col */}
          <div className="grid grid-cols-[260px_1fr] gap-3">
            {/* Metrics card */}
            <div className="bg-surface border border-line rounded-xl p-4 shadow-card">
              <div className="text-[13px] font-bold text-ink-1 mb-3">
                {t("portfolio.performance")}
              </div>
              <div className="flex flex-col gap-2.5">
                {metricRows.map((m) => (
                  <div key={m.label} className="flex items-center justify-between">
                    <span className="text-[11.5px] text-ink-2">{m.label}</span>
                    <span
                      className="text-[12px] font-semibold font-mono"
                      style={{ color: m.color ?? "var(--text-1)" }}
                    >
                      {m.value}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Area chart card */}
            <div className="bg-surface border border-line rounded-xl p-4 shadow-card flex flex-col">
              {/* Chart header — tabs + window selector */}
              <div className="flex items-center justify-between mb-3 shrink-0">
                <div className="flex gap-4">
                  {(["Account Value", "PnL"] as ChartTab[]).map((tab) => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setChartTab(tab)}
                      className={`text-[12px] font-semibold pb-0.5 transition-colors ${
                        chartTab === tab
                          ? "text-ink-1 border-b-2 border-accent"
                          : "text-ink-3 hover:text-ink-2"
                      }`}
                    >
                      {tab === "Account Value"
                        ? t("portfolio.accountValue")
                        : t("portfolio.pnl")}
                    </button>
                  ))}
                </div>
                <div className="flex gap-0.5">
                  {(["24H", "7D", "30D", "All"] as ChartWindow[]).map((w) => (
                    <button
                      key={w}
                      type="button"
                      onClick={() => setChartWindow(w)}
                      className={`px-2 py-0.5 rounded text-[11px] font-semibold transition-colors ${
                        chartWindow === w
                          ? "bg-surface-alt text-ink-1"
                          : "text-ink-3 hover:text-ink-2"
                      }`}
                    >
                      {tr(w)}
                    </button>
                  ))}
                </div>
              </div>
              {/* Chart */}
              <div className="flex-1 min-h-0">
                <AreaChart data={chartData} height={160} />
              </div>
            </div>
          </div>
        </div>

        {/* Launched strategies */}
        <section className="mb-5">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center">
              <span className="text-[15px] font-bold text-ink-1">
                {t("portfolio.launched")}
              </span>
              <span className="ml-2 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-surface-alt text-ink-2">
                {launched.length}
              </span>
            </div>
            <span className="text-[12px] text-ink-2">
              {t("metric.combinedPnL")}{" "}
              <b className={`font-mono ${netPnl >= 0 ? "text-profit" : "text-loss"}`}>
                {fmtSigned(netPnl)}
              </b>
            </span>
          </div>
          <div className="bg-surface border border-line rounded-xl overflow-hidden shadow-card">
            {strategies === null ? (
              <div className="text-ink-3 text-[12px] px-4 py-8 text-center">
                {t("portfolio.loading")}
              </div>
            ) : (
              <StratTable kind="launched" rows={launched} />
            )}
          </div>
        </section>

        {/* Markets glance */}
        <section className="mb-5">
          <MarketsGlance />
        </section>

        {/* In Testing */}
        <section>
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center">
              <span className="text-[15px] font-bold text-ink-1">
                {t("portfolio.inTesting")}
              </span>
              <span className="ml-2 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-surface-alt text-ink-2">
                {testing.length}
              </span>
            </div>
            <span className="text-[11.5px] text-ink-3">
              {t("metric.estimatedNote")}
            </span>
          </div>
          <div className="bg-surface border border-dashed border-line rounded-xl overflow-hidden shadow-card">
            {strategies === null ? (
              <div className="text-ink-3 text-[12px] px-4 py-8 text-center">
                {t("portfolio.loading")}
              </div>
            ) : (
              <StratTable kind="testing" rows={testing} />
            )}
          </div>
        </section>
      </main>
    </>
  );
}
