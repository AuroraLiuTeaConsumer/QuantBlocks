"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import { isTimeframe, TIMEFRAME_MS, TIMEFRAMES } from "@/lib/market-data/types";
import { IndicatorLegend } from "@/components/strategy/IndicatorLegend";
import type { StrategyGraph } from "@/lib/strategy/graphTypes";
import { HistoryChart, ALL_HISTORY_START_MS, MAX_RANGE_BARS, RANGE_SPAN_MS, type ChartView, type RangePreset, type RangeRequest, type TradeLocation } from "./HistoryChart";
import { displayLayout, type DisplayIndicator } from "@/lib/chart/display-indicators";
import { useChartPrefs } from "./useChartPrefs";
import { IndicatorsDialog } from "./IndicatorsDialog";
import { ChartTypeMenu } from "./ChartTypeMenu";
import { MultiPaneChart, type BarItem } from "@/components/strategy/MultiPaneChart";
import type { BacktestController } from "./useBacktestRun";
import type { PaperController } from "./usePaperSession";
import { TabBar } from "./ui";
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

const RANGES: Array<{ id: RangePreset; label: string; tip: string }> = [
  { id: "1D", label: "1D", tip: "Last day" },
  { id: "1W", label: "1W", tip: "Last week" },
  { id: "1M", label: "1M", tip: "Last month" },
  { id: "3M", label: "3M", tip: "Last 3 months" },
  { id: "6M", label: "6M", tip: "Last 6 months" },
  { id: "1Y", label: "1Y", tip: "Last year" },
  { id: "ALL", label: "All", tip: "All stored history" },
];

/** Interval each preset opens on, as in common charting tools. */
const PRESET_INTERVAL: Record<Exclude<RangePreset, "RUN">, string> = {
  "1D": "5m", "1W": "30m", "1M": "1h", "3M": "4h", "6M": "4h", "1Y": "1d", ALL: "1d",
};

/**
 * Interval for a display span: the preset's natural interval, or for the
 * backtest window the current one unless it would need more than
 * MAX_RANGE_BARS candles (then the finest interval that fits).
 */
export function intervalForSpan(preset: RangePreset, spanMs: number, current: string): string {
  if (preset !== "RUN") return PRESET_INTERVAL[preset];
  const fit = TIMEFRAMES.find((t) => spanMs / TIMEFRAME_MS[t] <= MAX_RANGE_BARS) ?? "1d";
  return isTimeframe(current) && TIMEFRAME_MS[current] >= TIMEFRAME_MS[fit] ? current : fit;
}

/** Current UTC time, as the chart's time axis is in UTC. */
function UtcClock() {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  if (now == null) return null;
  return <span className="tabular-nums">{new Date(now).toISOString().slice(11, 19)} UTC</span>;
}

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
  exchangeLabel, strategyId, location, locationKey, clearLocation, graph, onSaveGraph, paramsLocked, onCreateIndicator,
}: {
  bt: BacktestController;
  paper: PaperController;
  source: Source;
  instrument: string;
  exchangeLabel: string; strategyId: string; location: TradeLocation | null; locationKey: number; clearLocation: () => void;
  /** Saved strategy graph and its save action, so the Indicators panel can edit strategy indicators. */
  graph?: StrategyGraph | null; onSaveGraph?: (graph: StrategyGraph) => Promise<void>; paramsLocked?: string | null;
  /** Opens the custom indicator editor (from the Indicators dialog). */
  onCreateIndicator?: () => void;
}) {
  const tr = useUITranslation();
  const [tab, setTab] = useState<"chart" | "funding">("chart");
  const [indOpen, setIndOpen] = useState(false);
  const [prefs, setPrefs] = useChartPrefs();
  const setDisplays = useCallback((next: DisplayIndicator[]) => setPrefs((p) => ({ ...p, indicators: next })), [setPrefs]);
  const removeDisplay = useCallback((key: string) => setPrefs((p) => ({ ...p, indicators: p.indicators.filter((d) => d.key !== key) })), [setPrefs]);
  const view = useMemo<ChartView>(() => ({
    chartType: prefs.chartType, displayIndicators: prefs.indicators, showTradeLevels: prefs.tradeLevels, onRemoveDisplay: removeDisplay,
  }), [prefs, removeDisplay]);
  // Fullscreen: the panel covers the window (and the screen where allowed).
  const sectionRef = useRef<HTMLElement>(null);
  const [full, setFull] = useState(false);
  const toggleFull = useCallback(() => setFull((f) => !f), []);
  useEffect(() => {
    const el = sectionRef.current;
    if (full) {
      if (el && !document.fullscreenElement) el.requestFullscreen?.().catch(() => { /* window-sized fallback stays */ });
    } else if (document.fullscreenElement) {
      void document.exitFullscreen?.().catch(() => undefined);
    }
  }, [full]);
  useEffect(() => {
    const onChange = () => { if (!document.fullscreenElement) setFull(false); };
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      if (e.key === "F" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); toggleFull(); }
      else if (e.key === "Escape" && full && !document.querySelector("[role=dialog]")) setFull(false);
    };
    document.addEventListener("fullscreenchange", onChange);
    window.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("fullscreenchange", onChange); window.removeEventListener("keydown", onKey); };
  }, [full, toggleFull]);
  const usePaper = source === "paper" && paper.showChart;
  const [paperAnchor, setPaperAnchor] = useState<TradeLocation | null>(null);
  const [liveTf, setLiveTf] = useState<string | null>(null);
  const [hoverBar, setHoverBar] = useState<BarItem>();
  const [historyLast, setHistoryLast] = useState<BarItem>();
  const [rangeRequest, setRangeRequest] = useState<RangeRequest | null>(null);
  // The preset shown as selected; cleared when the user pans or zooms away.
  const [rangeShown, setRangeShown] = useState<RangePreset | null>(null);
  const rangeKey = useRef(0);
  const [rangeBusy, setRangeBusy] = useState(false);
  const clearRange = () => { setRangeRequest(null); setRangeShown(null); };
  useEffect(() => {if (location) {setTab("chart"); setLiveTf(null); clearRange();}}, [locationKey, location]);
  const focus = location ?? (usePaper ? paperAnchor : null);
  const stream = usePaper && !focus;
  const tf = source === "live" ? liveTf ?? location?.market?.timeframe ?? bt.chartTimeframe : usePaper ? paper.chartTimeframe : bt.chartTimeframe;
  const applyInterval = source === "live" ? setLiveTf : usePaper ? paper.setChartTimeframe : bt.setChartTimeframe;
  const setTf = (next: string) => { clearRange(); applyInterval(next); };
  const pickRange = (preset: RangePreset) => {
    // The live paper stream only holds recent bars: frame the range on the
    // session's stored history instead ("Reset view" returns to the stream).
    if (stream) setPaperAnchor({ time: paper.session?.barCursor ?? new Date().toISOString(), price: null, label: "", side: "" });
    const span = preset === "ALL" ? Date.now() - ALL_HISTORY_START_MS
      : preset === "RUN" ? (bt.runWindow ? Date.parse(bt.runWindow.end) - Date.parse(bt.runWindow.start) : 0)
      : RANGE_SPAN_MS[preset];
    const next = intervalForSpan(preset, span, tf);
    if (next !== tf) applyInterval(next);
    rangeKey.current += 1;
    setRangeRequest({ preset, key: rangeKey.current });
    setRangeShown(preset);
  };
  const indicators = usePaper ? paper.indicators : bt.indicators;
  const active = usePaper ? paper.activeIndicatorIds : bt.activeIndicatorIds;
  const toggle = usePaper ? paper.toggleIndicator : bt.toggleIndicator;
  const seed = useMemo(() => bt.bars ? {bars:bt.bars, indicators:bt.indicators} : undefined,[bt.bars,bt.indicators]);

  const historyShown = !stream && (source !== "live" || !!location) && !!(focus || (source === "backtest" && seed));
  const canRange = historyShown || (stream && !!paper.session);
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
  const overlayLegend = useMemo(() => {
    const strategyGroups = stream || !indicators ? [] : indicators.indicators
      .filter((g) => g.pane === "overlay" && active.has(g.nodeId))
      .map(g => ({id:g.nodeId, name:g.name, fields:g.fields.map(f => ({id:f.seriesId, label:f.label, color:f.color}))}));
    const displayGroups = prefs.indicators.flatMap((d) => {
      const l = displayLayout(d);
      return l && l.pane === "overlay" ? [{ id: l.key, name: l.name, fields: l.series.map((f) => ({ id: f.seriesId, label: f.label, color: f.color })) }] : [];
    });
    return [...strategyGroups, ...displayGroups];
  }, [stream, indicators, active, prefs.indicators]);

  return (
    <section ref={sectionRef} aria-label={tr("Chart")}
      className={full ? "hl-panel fixed inset-0 z-[70] flex min-h-0 min-w-0 flex-col rounded-none" : "hl-panel flex min-h-0 min-w-0 flex-[999_1_480px] flex-col"}>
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
          <div role="group" aria-label={tr("Chart interval")} style={{ scrollbarWidth: "none" }} className="flex min-w-0 gap-0.5 overflow-x-auto">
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
          <span className="h-[16px] w-px shrink-0 bg-line" aria-hidden="true" />
          <ChartTypeMenu value={prefs.chartType} onChange={(t) => setPrefs((p) => ({ ...p, chartType: t }))}
            tradeLevels={prefs.tradeLevels} onTradeLevels={(on) => setPrefs((p) => ({ ...p, tradeLevels: on }))} />
          <span className="flex-1" aria-hidden="true" />
          <button
            type="button"
            onClick={() => setIndOpen(true)}
            aria-haspopup="dialog"
            className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[13px] text-ink-1 hover:bg-surface-alt"
          >
            <span aria-hidden="true"><span className="font-serif italic">f</span><span className="text-[10px]">x</span></span>
            {tr("Indicators")}
            {prefs.indicators.length + (indicators?.indicators.filter((g) => active.has(g.nodeId)).length ?? 0) > 0 && (
              <span className="rounded bg-surface-alt px-1 text-[11px] tabular-nums text-ink-2">{prefs.indicators.length + (indicators?.indicators.filter((g) => active.has(g.nodeId)).length ?? 0)}</span>
            )}
          </button>
          <button type="button" onClick={toggleFull} aria-pressed={full}
            title={tr(full ? "Exit fullscreen (Esc)" : "Fullscreen mode (⇧F)")} aria-label={tr(full ? "Exit fullscreen" : "Fullscreen mode")}
            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-ink-1 hover:bg-surface-alt">
            {full
              ? <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M6 1.5V6H1.5M10 1.5V6h4.5M6 14.5V10H1.5M10 14.5V10h4.5" /></svg>
              : <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M1.5 5.5v-4h4M10.5 1.5h4v4M14.5 10.5v4h-4M5.5 14.5h-4v-4" /></svg>}
          </button>
        </div>
      )}
      <IndicatorsDialog open={indOpen} onClose={() => setIndOpen(false)} displays={prefs.indicators} onChangeDisplays={setDisplays}
        strategy={source === "live" ? null : indicators} active={active} onToggleStrategy={source === "live" ? null : toggle}
        graph={graph} onSaveGraph={onSaveGraph} lockedReason={paramsLocked}
        backtested={bt.runIndicatorParams} onCreateIndicator={onCreateIndicator} />
      <div className="relative min-h-0 flex-1">
        {tab === "funding" && (
          <div className="absolute inset-0 z-20 flex bg-surface"><FundingView instrument={instrument} /></div>
        )}
        {(
          <>
            <div className="pointer-events-none absolute left-3 right-[76px] top-2 z-10 flex flex-col gap-1 text-[13px]">
              <div className="flex flex-wrap items-center gap-2.5">
                <span>{location?.market?.venueSymbol ?? pair} · {tf} · {location?.market?.account.venue ?? exchangeLabel}{location?.market?.account.network === "testnet" && " · Testnet / "+tr("Mainnet candles")}</span>

                {source === "backtest" && bt.runWindow && (
                  <span className="flex items-center gap-1 text-[11.5px] text-ink-3" title={tr("Candles outside the backtest window are greyed out")}>
                    <span aria-hidden="true" className="inline-block h-2 w-2 rounded-[2px] bg-[rgba(150,160,160,0.45)]" />{tr("Outside backtest")}
                  </span>
                )}
                {latest && (
                  <span className="text-ink-2">
                    O<span style={{ color }}>{fmtPrice(latest.open)}</span> H<span style={{ color }}>{fmtPrice(latest.high)}</span> L
                    <span style={{ color }}>{fmtPrice(latest.low)}</span> C<span style={{ color }}>{fmtPrice(latest.close)}</span>
                    {change != null && <span style={{ color }}> {fmtSigned(change, Math.abs(change) >= 1 ? 1 : 4)} ({fmtSigned(changePct, 2)}%)</span>}
                  </span>
                )}
              </div>
              <IndicatorLegend groups={overlayLegend} />
              {location && <span className="w-fit rounded bg-surface px-1 text-xs text-accent-ink">{tr(location.label)} · {fmtCompactTime(location.time)} · {fmtPrice(location.price)}</span>}
            </div>
            <div className="absolute inset-0 overflow-hidden" style={{ visibility: stream ? "hidden" : "visible" }}>
              {!stream && (source !== "live" || location) && (focus || (source === "backtest" && seed)) ? (
                <HistoryChart key={historyKey} strategyId={strategyId} tf={tf} location={focus}
                  end={usePaper ? paper.session?.barCursor : undefined}
                  runStart={source === "backtest" ? bt.runWindow?.start : undefined}
                  runEnd={source === "backtest" ? bt.runWindow?.end : undefined}
                  rangeRequest={rangeRequest} onLoadingChange={setRangeBusy} onUserViewport={() => setRangeShown(null)}
                  active={active} seed={source === "backtest" ? seed : undefined} onLastBar={setHistoryLast} onHoverBar={setHoverBar}
                  trades={source === "live" ? liveTrades : usePaper ? paperTrades : btTrades} view={view}/>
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
                chartType={prefs.chartType}
                displayIndicators={prefs.indicators}
                onRemoveDisplay={removeDisplay}
              />
            </div>
          </>
        )}
      </div>
      {tab === "chart" && canRange && (
        <div className="flex h-[32px] shrink-0 items-center gap-3 border-t border-line-hair px-2.5 text-[12.5px]">
          <div role="group" aria-label={tr("Display range")} style={{ scrollbarWidth: "none" }} className="flex min-w-0 shrink items-center gap-0.5 overflow-x-auto">
            {RANGES.map((r) => (
              <button key={r.id} type="button" title={tr(r.tip)} aria-pressed={rangeShown === r.id}
                onClick={() => pickRange(r.id)}
                className={`relative h-[26px] shrink-0 rounded-[5px] px-[6px] ${rangeShown === r.id ? "text-accent-line" : "text-ink-2 hover:text-ink-1"}`}>
                {tr(r.label)}
                {rangeShown === r.id && <span aria-hidden="true" className="absolute inset-x-[6px] -bottom-[3px] h-[2px] rounded bg-[var(--accent-line)]" />}
              </button>
            ))}
          </div>
          {source === "backtest" && bt.runWindow && (
            <>
              <span className="h-[16px] w-px shrink-0 bg-line" aria-hidden="true" />
              <button type="button" title={tr("Frame the backtest window")} aria-pressed={rangeShown === "RUN"}
                onClick={() => pickRange("RUN")}
                className={`flex h-[26px] shrink-0 items-center gap-1.5 rounded-[5px] px-[6px] ${rangeShown === "RUN" ? "text-accent-line" : "text-ink-2 hover:text-ink-1"}`}>
                <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="M1.5 4.5v-3h3M11.5 1.5h3v3M14.5 11.5v3h-3M4.5 14.5h-3v-3" /><path d="M4.5 10.5l2.5-3 2 2 2.5-3.5" /></svg>
                {tr("Backtest")}
              </button>
            </>
          )}
          {rangeBusy && <span className="shrink-0 text-[11.5px] text-ink-3">{tr("Loading…")}</span>}
          <span className="flex-1" aria-hidden="true" />
          {focus && <button type="button" className="shrink-0 text-[12px] text-accent-ink" onClick={() => {clearLocation(); setPaperAnchor(null); clearRange();}}>{tr(usePaper && !location ? "Back to live" : "Reset view")}</button>}
          <span className="hidden shrink-0 text-[12px] text-ink-3 sm:inline"><UtcClock /></span>
        </div>
      )}
    </section>
  );
}
