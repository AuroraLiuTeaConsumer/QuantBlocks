"use client";

import { useEffect, useMemo, useState } from "react";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import { isTimeframe, TIMEFRAME_MS } from "@/lib/market-data/types";
import { HistoryChart, type TradeLocation } from "./HistoryChart";
import { MultiPaneChart, type BarItem } from "@/components/strategy/MultiPaneChart";
import type { BacktestController } from "./useBacktestRun";
import type { PaperController } from "./usePaperSession";
import { TabBar, Chevron } from "./ui";
import { fmtCompactTime, fmtPrice, fmtSigned, fmtShortDate } from "./format";

const INTERVALS: Array<{ id: string; label: string }> = [
  { id: "1m", label: "1m" },
  { id: "3m", label: "3m" },
  { id: "5m", label: "5m" },
  { id: "15m", label: "15m" },
  { id: "30m", label: "30m" },
  { id: "1h", label: "1h" },
  { id: "4h", label: "4h" },
  { id: "1d", label: "D" },
];

type Source = "backtest" | "paper" | "live";

function FundingView({ instrument }: { instrument: string }) {
  const { lang } = useLang();
  const tr = useUITranslation();
  const [rows, setRows] = useState<Array<{ t: number; r: number }> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const from = new Date(Date.now() - 60 * 86_400_000).toISOString();
    fetch(`/api/market-data/funding-rates?instrument=${encodeURIComponent(instrument)}&from=${from}&limit=500`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? "Funding unavailable");
        return d as Array<{ fundingTime: string; fundingRate: number }>;
      })
      .then((d) => setRows(d.map((x) => ({ t: new Date(x.fundingTime).getTime(), r: x.fundingRate })).sort((a, b) => a.t - b.t)))
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [instrument]);
  if (error) return <div className="flex flex-1 items-center justify-center text-[12.5px] text-ink-3">{tr(error)}</div>;
  if (!rows) return <div className="flex flex-1 items-center justify-center text-[12.5px] text-ink-3">{tr("Loading funding…")}</div>;
  if (rows.length === 0) return <div className="flex flex-1 items-center justify-center text-[12.5px] text-ink-3">{tr("No stored funding rates for {m}.", { m: instrument })}</div>;
  const max = Math.max(...rows.map((x) => Math.abs(x.r))) || 1;
  const W = 960;
  const H = 300;
  const bw = W / rows.length;
  const last = rows[rows.length - 1];
  const avg = rows.reduce((s, x) => s + x.r, 0) / rows.length;
  return (
    <div className="relative flex flex-1 flex-col px-3 pb-2 pt-9">
      <div className="absolute left-3 top-2 flex gap-4 text-[13px] text-ink-2">
        <span>{tr("Funding rate")} · {instrument}</span>
        <span>{tr("Last")} <span style={{ color: last.r >= 0 ? "var(--green)" : "var(--red)" }}>{(last.r * 100).toFixed(4)}%</span></span>
        <span>{tr("60d avg")} {(avg * 100).toFixed(4)}%</span>
      </div>
      <svg width="100%" height="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" className="min-h-0 flex-1">
        <path d={`M0 ${H / 2}H${W}`} stroke="#d0d8d8" />
        {rows.map((x, i) => {
          const h = (Math.abs(x.r) / max) * (H / 2 - 6);
          return <rect key={x.t} x={i * bw + bw * 0.15} width={Math.max(0.6, bw * 0.7)} y={x.r >= 0 ? H / 2 - h : H / 2} height={Math.max(0.5, h)} fill={x.r >= 0 ? "#199670" : "#d75c75"} />;
        })}
      </svg>
      <div className="flex justify-between text-[12px] text-ink-2">
        <span>{fmtShortDate(new Date(rows[0].t).toISOString(), lang)}</span>
        <span>{fmtShortDate(new Date(last.t).toISOString(), lang)}</span>
      </div>
    </div>
  );
}

export function ChartPanel({
  bt,
  paper,
  source,
  instrument,
  exchangeLabel, strategyId, location, locationKey, clearLocation,
}: {
  bt: BacktestController;
  paper: PaperController;
  source: Source;
  instrument: string;
  exchangeLabel: string; strategyId: string; location: TradeLocation | null; locationKey: number; clearLocation: () => void;
}) {
  const tr = useUITranslation();
  const [tab, setTab] = useState<"chart" | "funding">("chart");
  const [indOpen, setIndOpen] = useState(false);
  const usePaper = source === "paper" && paper.showChart;
  const [paperAnchor, setPaperAnchor] = useState<TradeLocation | null>(null);
  const [liveTf, setLiveTf] = useState<string | null>(null);
  const [hoverBar, setHoverBar] = useState<BarItem>();
  const [historyLast, setHistoryLast] = useState<BarItem>();
  useEffect(() => {if (location) {setTab("chart"); setLiveTf(null);}}, [locationKey, location]);
  const focus = location ?? (usePaper ? paperAnchor : null);
  const stream = usePaper && !focus;
  const tf = source === "live" ? liveTf ?? location?.market?.timeframe ?? bt.chartTimeframe : usePaper ? paper.chartTimeframe : bt.chartTimeframe;
  const setTf = source === "live" ? setLiveTf : usePaper ? paper.setChartTimeframe : bt.setChartTimeframe;
  const indicators = usePaper ? paper.indicators : bt.indicators;
  const active = usePaper ? paper.activeIndicatorIds : bt.activeIndicatorIds;
  const toggle = usePaper ? paper.toggleIndicator : bt.toggleIndicator;
  const seed = useMemo(() => bt.bars ? {bars:bt.bars, indicators:bt.indicators} : undefined,[bt.bars,bt.indicators]);

  const hasHistory = !!focus || (source === "backtest" && !!seed);
  const latest = hoverBar ?? (stream ? paper.latestBar : hasHistory ? historyLast : undefined);
  const change = latest ? latest.close - latest.open : undefined;
  const changePct = latest && change != null ? (change / latest.open) * 100 : undefined;
  const up = (change ?? 0) >= 0;
  const color = up ? "var(--green)" : "var(--red)";
  const pair = instrument.replace("-PERP", "") + "USDT";

  const btTrades = useMemo(
    () => bt.trades.map((t) => ({ ...t, side: (t.side === "short" ? "short" : "long") as "long" | "short" })),
    [bt.trades],
  );
  const paperTrades = useMemo(() => paper.trades.map(t => ({...t, side: t.side === "short" ? "short" as const : "long" as const})), [paper.trades]);
  const liveTrades = useMemo(() => [], []);
  const historyKey = [strategyId, source, tf, bt.runId, paper.session?.id, locationKey, focus?.time].join("/");
  useEffect(() => {setHoverBar(undefined);}, [historyKey]);
  useEffect(() => {setPaperAnchor(null);}, [paper.session?.id, source]);
  const interval = isTimeframe(tf) ? TIMEFRAME_MS[tf] : 0;

  return (
    <section aria-label={tr("Chart")} className="hl-panel flex min-h-0 min-w-0 flex-[999_1_480px] flex-col">
      <TabBar
        label={tr("Chart view")}
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "chart", label: tr("Chart") },
          { id: "funding", label: tr("Funding") },
        ]}
      />
      {tab === "chart" && (
        <div className="flex h-[38px] shrink-0 items-center gap-3.5 border-b border-line-hair px-2.5">
          <div role="group" aria-label={tr("Chart interval")} className="flex min-w-0 gap-0.5 overflow-x-auto">
            {INTERVALS.map((i) => (
              <button
                key={i.id}
                type="button"
                aria-pressed={tf === i.id}
                onClick={() => setTf(i.id)}
                className="h-[26px] shrink-0 rounded-[5px] px-[5px] text-[13px]"
                style={{ color: tf === i.id ? "var(--accent-line)" : "var(--text-1)" }}
              >
                {i.label}
              </button>
            ))}
          </div>
          <span className="h-[18px] w-px bg-line" />
          <div className="relative" hidden={source === "live"}>
            <button
              type="button"
              onClick={() => setIndOpen((o) => !o)}
              onBlur={() => setTimeout(() => setIndOpen(false), 150)}
              aria-expanded={indOpen}
              className="flex h-7 items-center gap-1.5 px-1.5 text-[13px] text-ink-1"
            >
              <span className="font-serif italic">f</span>
              <span className="-ml-1.5 text-[10px]">x</span>
              {tr("Indicators")}
              <Chevron up={indOpen} />
            </button>
            {indOpen && (
              <div className="absolute left-0 top-8 z-30 w-[220px] rounded-lg border border-line bg-surface py-1 shadow-[0_8px_24px_rgba(4,6,12,0.12)]">
                {!indicators || indicators.indicators.length === 0 ? (
                  <div className="px-3 py-2 text-[12px] text-ink-3">{tr("This strategy uses no chartable indicators.")}</div>
                ) : (
                  indicators.indicators.map((g) => (
                    <label key={g.nodeId} onMouseDown={(e) => e.preventDefault()} className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[12.5px] hover:bg-surface-alt">
                      <input type="checkbox" checked={active.has(g.nodeId)} onChange={() => toggle(g.nodeId)} className="h-3 w-3 accent-[#22a293]" />
                      <span className="truncate">{g.name}</span>
                      <span className="ml-auto text-[11px] text-ink-3">{tr(g.pane === "overlay" ? "overlay" : "pane")}</span>
                    </label>
                  ))
                )}
              </div>
            )}
          </div>
          {focus && <button type="button" className="ml-auto shrink-0 text-xs text-accent-ink" onClick={() => {clearLocation();setPaperAnchor(null);}}>{tr("Reset view")}</button>}
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        {tab === "funding" && (
          <div className="absolute inset-0 z-20 flex bg-surface"><FundingView instrument={instrument} /></div>
        )}
        {(
          <>
            <div className="pointer-events-none absolute left-3 top-2 z-10 flex flex-col gap-1 text-[13px]">
              <div className="flex flex-wrap items-center gap-2.5">
                <span>{location?.market?.venueSymbol ?? pair} · {tf} · {location?.market?.account.venue ?? exchangeLabel}{location?.market?.account.network === "testnet" && " · Testnet / "+tr("Mainnet candles")}</span>

                {latest && (
                  <span className="text-ink-2">
                    O<span style={{ color }}>{fmtPrice(latest.open)}</span> H<span style={{ color }}>{fmtPrice(latest.high)}</span> L
                    <span style={{ color }}>{fmtPrice(latest.low)}</span> C<span style={{ color }}>{fmtPrice(latest.close)}</span>
                    {change != null && <span style={{ color }}> {fmtSigned(change, Math.abs(change) >= 1 ? 1 : 4)} ({fmtSigned(changePct, 2)}%)</span>}
                  </span>
                )}
              </div>
              {location && <span className="w-fit rounded bg-surface px-1 text-xs text-accent-ink">{tr(location.label)} · {fmtCompactTime(location.time)} · {fmtPrice(location.price)}</span>}
            </div>
            <div className="absolute inset-0 overflow-hidden" style={{ visibility: stream ? "hidden" : "visible" }}>
              {!stream && (source !== "live" || location) && (focus || (source === "backtest" && seed)) ? (
                <HistoryChart key={historyKey} strategyId={strategyId} tf={tf} location={focus}
                  start={source === "backtest" ? bt.chartRange?.startTime : undefined}
                  end={source === "backtest" ? bt.chartRange?.endTime : usePaper ? paper.session?.barCursor : undefined}
                  active={active} seed={source === "backtest" ? seed : undefined} onLastBar={setHistoryLast} onHoverBar={setHoverBar}
                  trades={source === "live" ? liveTrades : usePaper ? paperTrades : btTrades}/>
              ) : !stream && <div className="grid h-full place-items-center text-xs text-ink-3">{tr(source === "live" ? "Select a live fill to locate it on the chart" : source === "paper" && !paper.session ? "Paper not started" : bt.barsLoading ? "Loading candles…" : "No stored candle at this time")}</div>}
            </div>
            <div className="absolute inset-0 overflow-hidden" style={{ visibility: stream ? "visible" : "hidden" }}>
              <MultiPaneChart
                ref={paper.chartRef}
                onHoverBar={setHoverBar}
                onViewport={(from,to) => {
                  const cursor = paper.session?.barCursor;
                  if (stream && cursor && interval && to*1000 < Date.parse(cursor)-interval*150)
                    setPaperAnchor({time:new Date((from+to)*500).toISOString(),price:null,label:"",side:""});
                }}
                fitHeight
                hideEquity
                streaming
                mode="paper"
                priceOverlays={paper.priceOverlays}
                indicatorPanes={paper.indicatorPanes}
              />
            </div>
          </>
        )}
      </div>
    </section>
  );
}
