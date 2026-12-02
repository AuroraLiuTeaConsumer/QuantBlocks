"use client";

import { useUITranslation, useLang } from "@/lib/i18n/I18nProvider";
import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { MultiPaneChart } from "./MultiPaneChart";
import type { BarItem, PaneSeriesConfig, IndicatorPaneConfig } from "./MultiPaneChart";
import type { IndicatorsResponse } from "@/app/api/strategies/[id]/indicators/route";
import { ChartIntervalSelector } from "./ChartIntervalSelector";
import { formatInstrumentLabel } from "./format";

const POLL_INTERVAL_MS = 1500;

type EquityPoint = { time: string; equity: number };
type RunStatus = "idle" | "running" | "success" | "error";

type DataQuality = {
  totalChecked: number;
  ohlcErrors: number;
  negativePrices: number;
  volumeErrors: number;
  spikeWarnings: number;
};

type SegmentLog = {
  startTime: string;
  endTime: string;
  barCount: number;
  warmupBars: number;
  tradeCount: number;
  metrics: Record<string, unknown> | null;
};

type SplitLog = {
  trainFraction: number;
  splitTime: string;
  train: SegmentLog;
  test: SegmentLog;
};

type BacktestRun = {
  id: string;
  status: string;
  metrics?: Record<string, unknown> | null;
  log?: {
    equityCurve?: EquityPoint[];
    error?: string;
    initialCapital?: number;
    dataSource?: "real" | "sample";
    dataSourceLabel?: string;
    dataQuality?: DataQuality | null;
    split?: SplitLog | null;
    splitUnavailable?: string | null;
    feeBps?: number;
    slippageBps?: number;
    language?: string;
    pythonStdout?: string | null;
    pythonWarnings?: string[] | null;
  } | null;
  startTime?: string | null;
  endTime?: string | null;
};

type Trade = {
  id?: string;
  side: string;
  entryTime: string;
  entryPrice: number;
  exitTime: string | null;
  exitPrice: number | null;
  qty: number;
  pnl: number;
};

function formatTime(iso: string | null | undefined, lang: string): string {
  if (iso == null || iso === "") return "—";
  try {
    const d = new Date(iso);
    return d.toLocaleString(lang, { dateStyle: "short", timeStyle: "short" });
  } catch {
    return String(iso);
  }
}

function formatPct(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
}

/**
 * For magnitudes that have no direction — max drawdown, win rate. Signing
 * them reads as "+39.16% drawdown", which is the opposite of what it means.
 */
function formatPctPlain(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return `${value.toFixed(2)}%`;
}

function formatNum(value: unknown, digits = 2): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return value.toLocaleString(undefined, { maximumFractionDigits: digits });
}


function compactDataSourceLabel(label: string | null, tr: ReturnType<typeof useUITranslation>): string {
  if (!label) return "";
  const source = label.match(/^([^\s]+)/)?.[1];
  const timeframe = label.match(/\b(1m|3m|5m|15m|30m|1h|4h|1d)\b/)?.[1];
  const coverage = label.match(/(\d+(?:\.\d+)?)%\s+coverage/i)?.[1];
  const bars = label.match(/(\d[\d,]*)\s+bars/i)?.[1];
  return [source, timeframe, coverage ? tr("{count}% cov", { count: coverage }) : bars ? tr("{count} bars", { count: bars }) : ""]
    .filter(Boolean)
    .join(" · ");
}

/**
 * In-sample vs out-of-sample comparison.
 *
 * The train column is the stretch you tune against; the test column is data
 * the parameters never saw. A strategy that only works in the left column is
 * a strategy fitted to the past, so the gap between the two is the number
 * worth reading — not the headline return above.
 */
function SplitPanel({ split }: { split: SplitLog }) {
  const { lang } = useLang();
  const tr = useUITranslation();
  const rows: Array<{
    label: string;
    key: string;
    format: (v: unknown) => string;
    higherIsBetter: boolean | null;
  }> = [
    { label: "Return", key: "totalReturnPct", format: (v) => formatPct(v as number), higherIsBetter: true },
    { label: "Sharpe", key: "sharpe", format: (v) => formatNum(v as number), higherIsBetter: true },
    { label: "Max DD", key: "maxDrawdownPct", format: (v) => formatPctPlain(v as number), higherIsBetter: false },
    {
      label: "Win Rate",
      key: "winRate",
      format: (v) => formatPctPlain(typeof v === "number" ? v * 100 : (v as number)),
      higherIsBetter: true,
    },
    {
      label: "Profit Factor",
      key: "profitFactor",
      // null = no losing trades (unbounded); undefined = no metrics at all
      format: (v) => (v === null ? "∞" : formatNum(v as number)),
      higherIsBetter: true,
    },
    { label: "Trades", key: "numberOfTrades", format: (v) => formatNum(v as number, 0), higherIsBetter: null },
    {
      label: "vs Buy & Hold",
      key: "benchmarkReturnPct",
      format: (v) => formatPct(v as number),
      higherIsBetter: null,
    },
  ];

  const trainMetrics = split.train.metrics ?? {};
  const testMetrics = split.test.metrics ?? {};

  const trainPct = Math.round(split.trainFraction * 100);

  const segmentRange = (s: SegmentLog) =>
    `${formatTime(s.startTime, lang)} → ${formatTime(s.endTime, lang)} · ${tr("{count} bars", { count: s.barCount })}`;

  return (
    <div className="border-t border-line px-4 py-3">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-[10px] font-bold uppercase tracking-[0.08em] text-ink-3">
          {tr("In-sample vs out-of-sample")}
        </span>
        <span className="text-[10px] text-ink-3">
          {trainPct}/{100 - trainPct} {tr("split at")} {formatTime(split.splitTime, lang)}
          {split.test.warmupBars > 0
            ? ` · ${tr("test indicators primed on {count} prior bars", { count: split.test.warmupBars })}`
            : ""}
        </span>
      </div>

      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full min-w-[420px] text-left text-xs">
          <thead>
            <tr className="border-b border-line bg-surface-alt text-[10px] uppercase text-ink-3">
              <th className="px-3 py-2 font-semibold">{tr("Metric")}</th>
              <th className="px-3 py-2 text-right font-semibold">
                {tr("Train")}
                <span className="ml-1 font-normal normal-case text-ink-3">{tr("(tuned on)")}</span>
              </th>
              <th className="px-3 py-2 text-right font-semibold">
                {tr("Test")}
                <span className="ml-1 font-normal normal-case text-ink-3">{tr("(unseen)")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const trainVal = trainMetrics[row.key];
              const testVal = testMetrics[row.key];
              let tone: string | undefined;
              if (
                row.higherIsBetter !== null &&
                typeof trainVal === "number" &&
                typeof testVal === "number" &&
                trainVal !== testVal
              ) {
                const testIsBetter =
                  row.higherIsBetter ? testVal > trainVal : testVal < trainVal;
                tone = testIsBetter ? "var(--green)" : "var(--red)";
              }
              return (
                <tr key={row.key} className="border-b border-line last:border-0">
                  <td className="px-3 py-1.5 text-ink-2">{tr(row.label)}</td>
                  <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                    {row.format(trainVal)}
                  </td>
                  <td
                    className="px-3 py-1.5 text-right font-mono font-semibold tabular-nums"
                    style={tone ? { color: tone } : undefined}
                  >
                    {row.format(testVal)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="mt-2 grid gap-1 text-[10px] leading-relaxed text-ink-3 sm:grid-cols-2">
        <span>{tr("Train:")} {segmentRange(split.train)}</span>
        <span>{tr("Test:")} {segmentRange(split.test)}</span>
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-ink-3">
        {tr("Both segments start flat with the full initial capital, so the columns compare directly. Tune against the train column; read the test column sparingly — every time you adjust a parameter after looking at it, it becomes a little less out-of-sample.")}
      </p>
    </div>
  );
}

function MetricCard({
  label,
  value,
  positive,
}: {
  label: string;
  value: string;
  positive?: boolean | null;
}) {
  const tr = useUITranslation();
  const tone =
    positive === true
      ? { bg: "var(--green-bg)", color: "var(--green)" }
      : positive === false
      ? { bg: "var(--red-bg)", color: "var(--red)" }
      : { bg: "var(--surface-2)", color: "var(--text-1)" };

  return (
    <div className="flex min-w-[76px] flex-col">
      <span className="text-[9px] font-bold uppercase tracking-[0.08em] text-ink-3">
        {tr(label)}
      </span>
      <span
        className="mt-0.5 font-mono text-[15px] font-bold tabular-nums"
        style={{ color: tone.color }}
      >
        {value}
      </span>
    </div>
  );
}

function buildEquityCurveFromTrades(
  trades: Trade[],
  initialCapital: number
): EquityPoint[] {
  const closed = trades
    .filter((t) => t.exitTime != null)
    .sort(
      (a, b) =>
        new Date(a.exitTime!).getTime() - new Date(b.exitTime!).getTime()
    );
  if (closed.length === 0) return [];
  const earliestEntry = closed.reduce((best, t) =>
    new Date(t.entryTime).getTime() < new Date(best.entryTime).getTime()
      ? t
      : best
  );
  const curve: EquityPoint[] = [
    { time: earliestEntry.entryTime, equity: initialCapital },
  ];
  let equity = initialCapital;
  for (const t of closed) {
    equity += t.pnl;
    curve.push({ time: t.exitTime!, equity });
  }
  return curve;
}

function getInitialCapital(run: BacktestRun): number {
  const fromLog = run.log?.initialCapital;
  if (typeof fromLog === "number" && Number.isFinite(fromLog) && fromLog > 0) {
    return fromLog;
  }
  const totalReturnPct = run.metrics?.totalReturnPct as number | undefined;
  const netPnl = run.metrics?.netPnl as number | undefined;
  if (
    typeof totalReturnPct === "number" &&
    Number.isFinite(totalReturnPct) &&
    totalReturnPct !== 0 &&
    typeof netPnl === "number" &&
    Number.isFinite(netPnl)
  ) {
    const derived = (netPnl * 100) / totalReturnPct;
    if (Number.isFinite(derived) && derived > 0) return derived;
  }
  return 10_000;
}

function toChartEquity(
  curve: EquityPoint[]
): { time: number; value: number }[] {
  return curve
    .filter((p) => p.time != null && p.time !== "")
    .map((p) => ({
      time: Math.floor(new Date(p.time).getTime() / 1000),
      value: p.equity,
    }))
    .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value));
}

function todayStr(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgoStr(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

// ── Slippage helpers ─────────────────────────────────────────────────────────

/**
 * Defaults to 0, which assumes every order fills at the reference price. That
 * is optimistic — real market orders cross the spread — so the control is kept
 * visible rather than buried in a settings panel.
 */
const DEFAULT_SLIPPAGE_BPS = 0;
const MAX_SLIPPAGE_BPS = 1000;

function slippageKey(strategyId: string): string {
  return `qb:slippageBps:${strategyId}`;
}

function loadSlippage(strategyId: string): string {
  try {
    const raw = localStorage.getItem(slippageKey(strategyId));
    if (raw != null && raw !== "" && Number.isFinite(Number(raw))) return raw;
  } catch { /* ignore */ }
  return String(DEFAULT_SLIPPAGE_BPS);
}

function saveSlippage(strategyId: string, value: string): void {
  try {
    localStorage.setItem(slippageKey(strategyId), value);
  } catch { /* ignore */ }
}

/** Blank or junk reads as 0; out-of-range values are clamped. */
function parseSlippage(raw: string): number {
  const n = Number.parseFloat(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(n, MAX_SLIPPAGE_BPS);
}

// ── Indicator toggle helpers ──────────────────────────────────────────────────

function loadActiveIds(strategyId: string, allNodeIds: string[]): Set<string> {
  try {
    const raw = localStorage.getItem(`qb:indicatorPanes:${strategyId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as string[];
      if (Array.isArray(parsed)) return new Set(parsed);
    }
  } catch { /* ignore */ }
  return new Set(allNodeIds); // default: all active
}

function saveActiveIds(strategyId: string, ids: Set<string>): void {
  try {
    localStorage.setItem(`qb:indicatorPanes:${strategyId}`, JSON.stringify([...ids]));
  } catch { /* ignore */ }
}

function deriveChartProps(
  indicators: IndicatorsResponse | null,
  activeIds: Set<string>,
): { priceOverlays: PaneSeriesConfig[]; indicatorPanes: IndicatorPaneConfig[] } {
  if (!indicators || indicators.indicators.length === 0) {
    return { priceOverlays: [], indicatorPanes: [] };
  }

  const times = indicators.times;
  const priceOverlays: PaneSeriesConfig[] = [];
  const indicatorPanes: IndicatorPaneConfig[] = [];

  for (const group of indicators.indicators) {
    if (!activeIds.has(group.nodeId)) continue;

    if (group.pane === "overlay") {
      for (const field of group.fields) {
        priceOverlays.push({
          seriesId: field.seriesId,
          label: field.label,
          type: field.seriesType,
          color: field.color,
          data: times
            .map((t, i) => ({ time: t, value: field.values[i] }))
            .filter((p): p is { time: number; value: number } => p.value != null),
        });
      }
    } else {
      const paneFields: PaneSeriesConfig[] = group.fields.map((field) => ({
        seriesId: field.seriesId,
        label: field.label,
        type: field.seriesType,
        color: field.color,
        data: times
          .map((t, i) => ({ time: t, value: field.values[i] }))
          .filter((p): p is { time: number; value: number } => p.value != null),
      }));
      indicatorPanes.push({
        paneId: group.nodeId,
        series: paneFields,
      });
    }
  }

  return { priceOverlays, indicatorPanes };
}

export function BacktestPanel({
  strategyId,
  strategyInstrument,
  strategyTimeframe = "1h",
  disableRun = false,
  activeTab = "backtest",
  paperSessionBusy = false,
  onTabChange,
}: {
  strategyId: string;
  strategyInstrument?: string;
  strategyTimeframe?: string;
  disableRun?: boolean;
  activeTab?: "backtest" | "paper";
  paperSessionBusy?: boolean;
  onTabChange?: (tab: "backtest" | "paper") => void;
}) {
  const { lang } = useLang();
  const tr = useUITranslation();
  const [status, setStatus] = useState<RunStatus>("idle");
  const [runId, setRunId] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<Record<string, unknown> | null>(null);
  const [split, setSplit] = useState<SplitLog | null>(null);
  const [splitUnavailable, setSplitUnavailable] = useState<string | null>(null);
  const [equityCurve, setEquityCurve] = useState<EquityPoint[]>([]);
  const [trades, setTrades] = useState<Trade[]>([]);
  const [bars, setBars] = useState<BarItem[] | undefined>(undefined);
  const [barsUnavailable, setBarsUnavailable] = useState(false);
  const [barsLoading, setBarsLoading] = useState(false);
  const [chartTimeframe, setChartTimeframe] = useState(strategyTimeframe);
  const [error, setError] = useState<string | null>(null);
  const [dataSourceLabel, setDataSourceLabel] = useState<string | null>(null);
  const [tradesExpanded, setTradesExpanded] = useState(false);
  const [fromDate, setFromDate] = useState(() => daysAgoStr(90));
  const [toDate, setToDate] = useState(() => todayStr());
  // String-backed so the field can be cleared while typing; parsed on submit.
  const [slippageBps, setSlippageBps] = useState(String(DEFAULT_SLIPPAGE_BPS));
  const [runCosts, setRunCosts] = useState<{ feeBps?: number; slippageBps?: number } | null>(
    null,
  );
  const [pythonWarnings, setPythonWarnings] = useState<string[]>([]);
  const [pythonStdout, setPythonStdout] = useState<string | null>(null);

  // Indicator state
  const [indicators, setIndicators] = useState<IndicatorsResponse | null>(null);
  const [activeIndicatorIds, setActiveIndicatorIds] = useState<Set<string>>(new Set());
  const [indicatorDropdownOpen, setIndicatorDropdownOpen] = useState(false);
  const indicatorsRequestRef = useRef(0);

  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const mountedRef = useRef(true);
  const strategyIdRef = useRef(strategyId);
  const strategyTimeframeRef = useRef(strategyTimeframe);
  const runStrategyIdRef = useRef<string | null>(null);
  const runStrategyTimeframeRef = useRef<string | null>(null);
  const previousTimeframeRef = useRef(strategyTimeframe);
  const chartTimeframeRef = useRef(strategyTimeframe);
  const barsRequestRef = useRef(0);
  const completedRangeRef = useRef<{
    strategyId: string;
    startTime: string | null;
    endTime: string | null;
  } | null>(null);

  strategyIdRef.current = strategyId;
  strategyTimeframeRef.current = strategyTimeframe;

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (previousTimeframeRef.current === strategyTimeframe) return;
    previousTimeframeRef.current = strategyTimeframe;
    stopPolling();
    runStrategyIdRef.current = null;
    runStrategyTimeframeRef.current = null;
    chartTimeframeRef.current = strategyTimeframe;
    completedRangeRef.current = null;
    barsRequestRef.current += 1;
    indicatorsRequestRef.current += 1;
    setChartTimeframe(strategyTimeframe);
    setRunId(null);
    setMetrics(null);
    setEquityCurve([]);
    setTrades([]);
    setBars(undefined);
    setBarsUnavailable(false);
    setBarsLoading(false);
    setError(null);
    setDataSourceLabel(null);
    setTradesExpanded(false);
    setStatus("idle");
    setIndicators(null);
    setSplit(null);
    setSplitUnavailable(null);
    setRunCosts(null);
    setPythonWarnings([]);
    setPythonStdout(null);
  }, [strategyTimeframe, stopPolling]);

  // Slippage is a per-strategy preference, read on the client only.
  useEffect(() => {
    setSlippageBps(loadSlippage(strategyId));
  }, [strategyId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      stopPolling();
    };
  }, [stopPolling]);

  const fetchTrades = useCallback(async (rid: string) => {
    const res = await fetch(`/api/backtests/${rid}/trades`);
    if (!res.ok) return;
    const data = await res.json();
    if (Array.isArray(data) && mountedRef.current) setTrades(data as Trade[]);
  }, []);

  const fetchBars = useCallback(async (
    sid: string,
    timeframe: string,
    startTime?: string | null,
    endTime?: string | null,
  ) => {
    const requestId = ++barsRequestRef.current;
    setBarsLoading(true);
    const params = new URLSearchParams({ timeframe, limit: "2000" });
    if (startTime) params.set("start", startTime);
    if (endTime) {
      // BacktestRun.endTime is the final candle's open time; the bars endpoint
      // uses an exclusive end boundary, so advance it by 1 ms to include it.
      params.set("end", new Date(new Date(endTime).getTime() + 1).toISOString());
    }
    let res: Response;
    try {
      res = await fetch(`/api/strategies/${sid}/bars?${params.toString()}`);
    } catch {
      if (mountedRef.current && requestId === barsRequestRef.current) {
        setBars(undefined);
        setBarsUnavailable(true);
        setBarsLoading(false);
      }
      return;
    }
    if (!mountedRef.current || requestId !== barsRequestRef.current) return;
    // In idle mode runStrategyIdRef is null — fall back to the current strategy.
    const expectedSid = runStrategyIdRef.current ?? strategyIdRef.current;
    const stillCurrent =
      expectedSid === sid &&
      chartTimeframeRef.current === timeframe;
    if (!stillCurrent) return;
    if (!res.ok) {
      setBars(undefined);
      setBarsUnavailable(true);
      setBarsLoading(false);
      return;
    }
    const data = await res.json();
    if (!mountedRef.current || requestId !== barsRequestRef.current) return;
    if (
      (runStrategyIdRef.current ?? strategyIdRef.current) !== sid ||
      chartTimeframeRef.current !== timeframe
    )
      return;
    if (Array.isArray(data)) {
      const nextBars = data as BarItem[];
      setBars(nextBars.length > 0 ? nextBars : undefined);
      setBarsUnavailable(nextBars.length === 0);
    }
    setBarsLoading(false);
  }, []);

  const fetchIndicators = useCallback(async (
    sid: string,
    timeframe: string,
    startTime?: string | null,
    endTime?: string | null,
  ) => {
    const requestId = ++indicatorsRequestRef.current;
    const params = new URLSearchParams({ timeframe, limit: "2000" });
    if (startTime) params.set("start", startTime);
    if (endTime) {
      params.set("end", new Date(new Date(endTime).getTime() + 1).toISOString());
    }
    try {
      const res = await fetch(`/api/strategies/${sid}/indicators?${params.toString()}`);
      if (!mountedRef.current || requestId !== indicatorsRequestRef.current) return;
      if (!res.ok) return;
      const data = (await res.json()) as IndicatorsResponse;
      if (!mountedRef.current || requestId !== indicatorsRequestRef.current) return;
      if (
        (runStrategyIdRef.current ?? strategyIdRef.current) !== sid ||
        chartTimeframeRef.current !== timeframe
      ) return;
      setIndicators(data);
      // On first load, set all nodes active; respect persisted prefs thereafter.
      setActiveIndicatorIds((prev) => {
        if (prev.size === 0) {
          const allIds = data.indicators.map((g) => g.nodeId);
          return loadActiveIds(sid, allIds);
        }
        return prev;
      });
    } catch { /* indicators are optional context */ }
  }, []);

  // Load preview bars + indicators immediately on mount and whenever the strategy
  // or its execution timeframe changes.
  useEffect(() => {
    if (runStrategyIdRef.current !== null) return; // backtest in progress — don't clobber
    void fetchBars(strategyId, chartTimeframeRef.current);
    void fetchIndicators(strategyId, chartTimeframeRef.current);
  }, [strategyId, strategyTimeframe, fetchBars, fetchIndicators]);

  const handleChartTimeframeChange = useCallback((timeframe: string) => {
    if (timeframe === chartTimeframeRef.current) return;
    chartTimeframeRef.current = timeframe;
    setChartTimeframe(timeframe);
    const range = completedRangeRef.current;
    if (range) {
      void fetchBars(range.strategyId, timeframe, range.startTime, range.endTime);
      void fetchIndicators(range.strategyId, timeframe, range.startTime, range.endTime);
    } else {
      // Idle mode — reload preview at the new display interval.
      void fetchBars(strategyIdRef.current, timeframe);
      void fetchIndicators(strategyIdRef.current, timeframe);
    }
  }, [fetchBars, fetchIndicators]);

  const handleRunComplete = useCallback(
    (run: BacktestRun, rid: string) => {
      setMetrics(run.metrics ?? null);
      setSplit(run.log?.split ?? null);
      setSplitUnavailable(run.log?.splitUnavailable ?? null);
      setRunCosts(
        run.log?.feeBps != null || run.log?.slippageBps != null
          ? { feeBps: run.log?.feeBps, slippageBps: run.log?.slippageBps }
          : null,
      );
      setPythonWarnings(run.log?.pythonWarnings ?? []);
      setPythonStdout(run.log?.pythonStdout ?? null);
      setStatus("success");
      setDataSourceLabel(run.log?.dataSourceLabel ?? null);

      const logCurve = run.log?.equityCurve;
      if (Array.isArray(logCurve) && logCurve.length > 0) {
        setEquityCurve(logCurve);
      }

      const sid = runStrategyIdRef.current ?? strategyIdRef.current;
      const tf = chartTimeframeRef.current;
      completedRangeRef.current = {
        strategyId: sid,
        startTime: run.startTime ?? null,
        endTime: run.endTime ?? null,
      };
      void fetchBars(sid, tf, run.startTime, run.endTime);
      void fetchIndicators(sid, tf, run.startTime, run.endTime);

      const initialCapital = getInitialCapital(run);
      fetchTrades(rid).then(() => {
        if (!mountedRef.current) return;
        if (!Array.isArray(logCurve) || logCurve.length === 0) {
          setTrades((currentTrades) => {
            if (!mountedRef.current) return currentTrades;
            const curve = buildEquityCurveFromTrades(currentTrades, initialCapital);
            setEquityCurve(curve);
            return currentTrades;
          });
        }
      });
    },
    [fetchTrades, fetchBars, fetchIndicators]
  );

  const pollRun = useCallback(
    async (rid: string) => {
      const res = await fetch(`/api/backtests/${rid}`);
      if (!res.ok || !mountedRef.current) return;
      const run = (await res.json()) as BacktestRun;
      const isDone =
        run.status === "finished" ||
        run.status === "completed" ||
        run.status === "success";
      const isFail = run.status === "error" || run.status === "failed";
      if (isDone) {
        stopPolling();
        if (!mountedRef.current) return;
        if (
          strategyIdRef.current !== runStrategyIdRef.current ||
          strategyTimeframeRef.current !== runStrategyTimeframeRef.current
        ) {
          setRunId(null);
          setStatus("idle");
          return;
        }
        handleRunComplete(run, rid);
        return;
      }
      if (isFail) {
        stopPolling();
        if (mountedRef.current) {
          const errMsg =
            typeof run.log === "object" && run.log && "error" in run.log
              ? String(run.log.error)
              : "Backtest failed";
          setError(errMsg);
          setStatus("error");
        }
      }
    },
    [stopPolling, handleRunComplete]
  );

  const startPolling = useCallback(
    (rid: string) => {
      stopPolling();
      pollTimerRef.current = setInterval(() => pollRun(rid), POLL_INTERVAL_MS);
      pollRun(rid);
    },
    [stopPolling, pollRun]
  );

  const handleRunBacktest = async () => {
    setError(null);
    setRunId(null);
    setMetrics(null);
    setEquityCurve([]);
    setTrades([]);
    // Don't clear bars — keep the idle preview visible while the backtest runs.
    // Cancel any in-flight idle bar/indicator fetch so it can't land after the run starts.
    setBarsLoading(false);
    barsRequestRef.current += 1;
    indicatorsRequestRef.current += 1;
    completedRangeRef.current = null;
    setDataSourceLabel(null);
    setTradesExpanded(false);
    setStatus("running");
    setIndicators(null);
    setSplit(null);
    setSplitUnavailable(null);
    setRunCosts(null);
    setPythonWarnings([]);
    setPythonStdout(null);

    try {
      const body: Record<string, string | number> = {
        slippageBps: parseSlippage(slippageBps),
      };
      if (fromDate) body.startTime = new Date(fromDate).toISOString();
      if (toDate) {
        // include the full end day by moving to end-of-day
        const end = new Date(toDate);
        end.setDate(end.getDate() + 1);
        body.endTime = end.toISOString();
      }

      const res = await fetch(`/api/strategies/${strategyId}/backtests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as BacktestRun & {
        error?: string;
        details?: unknown;
      };

      if (!mountedRef.current) return;

      if (!res.ok) {
        const message =
          data.error ??
          (Array.isArray(data.details)
            ? (data.details as { message?: string }[])
                .map((d) => d.message)
                .join("; ")
            : `Request failed (${res.status})`);
        setError(String(message));
        setStatus("error");
        return;
      }

      const run = data as BacktestRun;
      const rid =
        ((data as Record<string, unknown>).runId as string | undefined) ??
        ((data as Record<string, unknown>).id as string | undefined);
      if (!rid) {
        setError("No run id in response");
        setStatus("error");
        return;
      }

      setRunId(rid);
      runStrategyIdRef.current = strategyId;
      runStrategyTimeframeRef.current = strategyTimeframe;

      if (run.status === "completed" && run.metrics != null) {
        handleRunComplete(run, rid);
        return;
      }
      startPolling(rid);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : "Network error");
        setStatus("error");
      }
    }
  };

  const toggleIndicator = (nodeId: string) => {
    setActiveIndicatorIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      saveActiveIds(strategyId, next);
      return next;
    });
  };

  // Derive chart props from indicator data. Memoized so the arrays keep a
  // stable identity across unrelated re-renders — otherwise the (non-streaming)
  // MultiPaneChart effect, which lists priceOverlays/indicatorPanes in its deps,
  // would recreate the entire chart on every render and drop zoom/crosshair.
  const { priceOverlays, indicatorPanes } = useMemo(
    () => deriveChartProps(indicators, activeIndicatorIds),
    [indicators, activeIndicatorIds],
  );

  const totalReturn = metrics?.totalReturnPct as number | undefined;
  const netPnl = metrics?.netPnl as number | undefined;
  const sharpe = metrics?.sharpe as number | undefined;
  const sortino = metrics?.sortino as number | undefined;
  const calmar = metrics?.calmar as number | undefined;
  const maxDD = metrics?.maxDrawdownPct as number | undefined;
  const winRate = metrics?.winRate as number | undefined;
  const numTrades = metrics?.numberOfTrades as number | undefined;
  const benchmarkReturn = metrics?.benchmarkReturnPct as number | undefined;
  const fundingCost = metrics?.fundingCostPaid as number | undefined;
  const latestBar = bars?.[bars.length - 1];
  const previousBar = bars && bars.length > 1 ? bars[bars.length - 2] : undefined;
  const priceDelta =
    latestBar && previousBar ? latestBar.close - previousBar.close : undefined;
  const priceDeltaPct =
    latestBar && previousBar && previousBar.close !== 0
      ? (priceDelta! / previousBar.close) * 100
      : undefined;
  const instrumentLabel = formatInstrumentLabel(strategyInstrument);
  const compactSource = compactDataSourceLabel(dataSourceLabel, tr);

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div className="flex h-[60px] shrink-0 items-center justify-between border-b border-line px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#f7931a] text-[12px] font-bold text-white">
            B
          </span>
          <span className="shrink-0 text-[15px] font-bold text-ink-1">{instrumentLabel}</span>
          <span className="text-xs text-ink-3">· {chartTimeframe} {tr("· Binance Perp")}</span>
          {latestBar && (
            <div className="hidden items-center gap-3 font-mono text-xs tabular-nums text-profit md:flex">
              <span>{tr("O")} {formatNum(latestBar.open, 3)}</span>
              <span>{tr("H")} {formatNum(latestBar.high, 3)}</span>
              <span>{tr("L")} {formatNum(latestBar.low, 3)}</span>
              <span>{tr("C")} {formatNum(latestBar.close, 3)}</span>
              {typeof priceDelta === "number" && typeof priceDeltaPct === "number" && (
                <span className={priceDelta >= 0 ? "text-profit" : "text-loss"}>
                  {priceDelta >= 0 ? "+" : ""}
                  {formatNum(priceDelta, 3)} ({priceDeltaPct >= 0 ? "+" : ""}
                  {priceDeltaPct.toFixed(2)}%)
                </span>
              )}
            </div>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {/* Indicators toggle dropdown */}
          {indicators && indicators.indicators.length > 0 && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setIndicatorDropdownOpen((o) => !o)}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink-2 hover:bg-surface-alt"
              >
                {tr("Indicators")}
                <svg width="10" height="10" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d={indicatorDropdownOpen ? "M3.5 8.5 7 5l3.5 3.5" : "M3.5 5.5 7 9l3.5-3.5"} />
                </svg>
              </button>
              {indicatorDropdownOpen && (
                <div className="absolute right-0 top-full z-10 mt-1 min-w-[180px] rounded-lg border border-line bg-surface shadow-card">
                  <div className="py-1">
                    {indicators.indicators.map((group) => (
                      <label
                        key={group.nodeId}
                        className="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-xs text-ink-2 hover:bg-surface-alt"
                      >
                        <input
                          type="checkbox"
                          checked={activeIndicatorIds.has(group.nodeId)}
                          onChange={() => toggleIndicator(group.nodeId)}
                          className="h-3 w-3 accent-accent"
                        />
                        <span className="truncate">{group.name}</span>
                        <span className="ml-auto text-[10px] text-ink-3">
                          {group.pane === "overlay" ? tr("overlay") : tr("pane")}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
          <ChartIntervalSelector
            value={chartTimeframe}
            onChange={handleChartTimeframeChange}
            loading={barsLoading}
          />
        </div>
      </div>

      <div className="relative min-h-0 flex-1 overflow-hidden">
        {(bars !== undefined || barsLoading) && (
          <div className="h-full">
            {barsUnavailable && (
              <p className="border-b border-line px-4 py-1 text-[11px] text-warn">
                {status === "success"
                  ? tr("Price bars unavailable; showing equity only.")
                  : tr("No market bars available for the selected interval.")}
              </p>
            )}
            {bars !== undefined && <MultiPaneChart
              mode="backtest"
              bars={bars}
              equity={toChartEquity(equityCurve)}
              fitHeight
              heightTop={420}
              heightBottom={150}
              priceOverlays={priceOverlays}
              indicatorPanes={indicatorPanes}
              trades={trades.map((t) => ({
                side:
                  t.side.toLowerCase() === "buy" || t.side.toLowerCase() === "long"
                    ? ("long" as const)
                    : ("short" as const),
                entryTime: t.entryTime,
                exitTime: t.exitTime,
                entryPrice: t.entryPrice,
                exitPrice: t.exitPrice,
              }))}
            />}
          </div>
        )}

        {status === "idle" && !error && bars === undefined && !barsLoading && (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-profit-bg">
              <span className="text-base text-profit">▷</span>
            </div>
            <div className="text-[13px] font-semibold text-ink-2">
              {tr("Run a backtest to see results")}
            </div>
            <div className="text-[11px] text-ink-3">
              {tr("Simulates your strategy against historical bars")}
            </div>
          </div>
        )}

        {status === "running" && (
          <div className="pointer-events-none absolute inset-x-0 top-24 flex justify-center">
            <div className="flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-xs text-ink-2 shadow-card">
              <span className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-line-strong border-t-profit" />
              {tr("Simulating strategy on historical bars…")}
            </div>
          </div>
        )}
      </div>

      <div className="shrink-0 border-t border-line bg-surface">
        <div className="flex min-h-[54px] items-center gap-3 overflow-x-auto whitespace-nowrap px-4 py-2">

          <span
            title={dataSourceLabel ? tr(dataSourceLabel) : undefined}
            className="inline-flex max-w-[320px] shrink items-center gap-1.5 truncate rounded-full border px-2.5 py-1 text-[11px] font-semibold"
            style={{
              background:
                status === "running"
                  ? "var(--accent-bg)"
                  : status === "success"
                  ? "var(--green-bg)"
                  : status === "error"
                  ? "var(--red-bg)"
                  : "var(--surface-2)",
              borderColor:
                status === "success"
                  ? "rgba(8,153,129,0.22)"
                  : status === "error"
                  ? "rgba(242,54,69,0.22)"
                  : "var(--border)",
              color:
                status === "running"
                  ? "var(--accent)"
                  : status === "success"
                  ? "var(--green)"
                  : status === "error"
                  ? "var(--red)"
                  : "var(--text-2)",
            }}
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
            <span className="truncate">
              {status === "idle" && tr("Idle")}
              {status === "running" && tr("Running")}
              {status === "success" && `${tr("Completed")}${compactSource ? ` · ${compactSource}` : ""}`}
              {status === "error" && tr("Error")}
            </span>
          </span>

          {status === "success" && trades.length > 0 && (
            <button
              type="button"
              onClick={() => setTradesExpanded((expanded) => !expanded)}
              aria-expanded={tradesExpanded}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink-2 transition hover:bg-surface-alt"
            >
              {tr("Trades")} {formatNum(numTrades, 0)}
              <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={tradesExpanded ? "M3.5 8.5 7 5l3.5 3.5" : "M3.5 5.5 7 9l3.5-3.5"} />
              </svg>
            </button>
          )}

          <div className="ml-auto flex shrink-0 items-center gap-2">
            <span className="text-[11px] font-medium text-ink-3">{tr("From")}</span>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              disabled={status === "running"}
              max={toDate || undefined}
              className="w-[132px] rounded-md border border-line bg-surface-alt px-2 py-1.5 text-xs text-ink-1 focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50"
            />
            <span className="text-[11px] font-medium text-ink-3">{tr("To")}</span>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              disabled={status === "running"}
              min={fromDate || undefined}
              className="w-[132px] rounded-md border border-line bg-surface-alt px-2 py-1.5 text-xs text-ink-1 focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50"
            />
            <label
              className="flex shrink-0 items-center gap-1.5"
              title={tr(
                "One-way slippage in basis points, applied to every fill including " +
                "stop-loss and take-profit exits. 0 assumes you always trade at the " +
                "reference price, which is optimistic — market orders cross the spread. " +
                "100 bps = 1%."
              )}
            >
              <span className="text-[11px] font-medium text-ink-3">{tr("Slippage")}</span>
              <span className="relative inline-flex items-center">
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={MAX_SLIPPAGE_BPS}
                  step={0.5}
                  value={slippageBps}
                  onChange={(e) => {
                    setSlippageBps(e.target.value);
                    saveSlippage(strategyId, e.target.value);
                  }}
                  onBlur={(e) => {
                    // Normalize on the way out so the field never shows junk.
                    const normalized = String(parseSlippage(e.target.value));
                    setSlippageBps(normalized);
                    saveSlippage(strategyId, normalized);
                  }}
                  disabled={status === "running"}
                  aria-label={tr("Slippage in basis points")}
                  className="w-[74px] rounded-md border border-line bg-surface-alt py-1.5 pl-2 pr-7 text-xs text-ink-1 focus:outline-none focus:ring-1 focus:ring-accent disabled:opacity-50"
                />
                <span className="pointer-events-none absolute right-2 text-[10px] font-medium text-ink-3">
                  {tr("bps")}
                </span>
              </span>
            </label>
            {status === "success" && runId && (
              <a
                href={`/api/backtests/${runId}/export`}
                download
                className="inline-flex items-center gap-1.5 rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink-2 hover:bg-surface-alt"
              >
                <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M7 1.5v7M4 6l3 3 3-3M2 12h10" />
                </svg>
                {tr("Export")}
              </a>
            )}
            <button
              type="button"
              onClick={handleRunBacktest}
              disabled={status === "running" || disableRun}
              className="inline-flex min-w-[108px] items-center justify-center gap-1.5 rounded-md bg-profit px-3 py-2 text-xs font-bold text-white shadow-[0_1px_4px_rgba(8,153,129,0.25)] transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {status === "running" ? (
                <>
                  <span className="inline-block h-2.5 w-2.5 animate-spin rounded-full border-2 border-white/40 border-t-white" />
                  {tr("Running")}
                </>
              ) : (
                <>
                  <svg width="11" height="11" viewBox="0 0 11 11" fill="currentColor" aria-hidden="true">
                    <polygon points="2,1 10,5.5 2,10" />
                  </svg>
                  {tr("Run Backtest")}
                </>
              )}
            </button>
          </div>
        </div>

      {/* Error */}
      {error && (
        <div className="border-b border-loss/30 bg-loss-bg px-4 py-2 text-xs text-loss">
          {tr(error)}
        </div>
      )}

      {/* Metrics */}
      {status === "success" && metrics != null && (
        <div className="grid grid-cols-4 gap-x-6 gap-y-2 border-t border-line px-4 py-2 sm:grid-cols-6 lg:grid-cols-10">
          {/* Row 1 */}
          <MetricCard
            label={tr("Return")}
            value={formatPct(totalReturn)}
            positive={typeof totalReturn === "number" ? totalReturn >= 0 : null}
          />
          <MetricCard
            label={tr("Net PnL")}
            value={formatNum(netPnl)}
            positive={typeof netPnl === "number" ? netPnl >= 0 : null}
          />
          <MetricCard
            label={tr("Sharpe")}
            value={formatNum(sharpe)}
            positive={typeof sharpe === "number" ? sharpe >= 0 : null}
          />
          <MetricCard
            label={tr("Sortino")}
            value={formatNum(sortino)}
            positive={typeof sortino === "number" ? sortino >= 0 : null}
          />
          <MetricCard
            label={tr("Calmar")}
            value={formatNum(calmar)}
            positive={typeof calmar === "number" ? calmar >= 0 : null}
          />
          {/* Row 2 */}
          <MetricCard label={tr("Max DD")} value={formatPctPlain(maxDD)} positive={false} />
          <MetricCard
            label={tr("Win Rate")}
            value={formatPctPlain(typeof winRate === "number" ? winRate * 100 : winRate)}
            positive={typeof winRate === "number" ? winRate >= 0.5 : null}
          />
          <MetricCard label={tr("Trades")} value={formatNum(numTrades, 0)} />
          <MetricCard
            label={tr("Benchmark")}
            value={formatPct(benchmarkReturn)}
            positive={typeof benchmarkReturn === "number" ? benchmarkReturn >= 0 : null}
          />
          <MetricCard
            label={tr("Funding")}
            value={
              typeof fundingCost === "number" && fundingCost !== 0
                ? `${fundingCost > 0 ? "-" : "+"}${formatNum(Math.abs(fundingCost))}`
                : "—"
            }
            positive={typeof fundingCost === "number" ? fundingCost <= 0 : null}
          />
        </div>
      )}

      {/* Lookahead and other advisories from a Python strategy. Loud on
          purpose: a flagged run's numbers are not worth reading. */}
      {status === "success" && pythonWarnings.length > 0 && (
        <div className="border-t border-warn/30 bg-warn-bg px-4 py-2">
          {pythonWarnings.map((w, i) => (
            <div key={i} className="text-[11px] leading-relaxed text-warn">
              <span className="font-bold uppercase tracking-[0.08em]">{tr("Warning")}</span>
              {" \u2014 "}
              {tr(w)}
            </div>
          ))}
        </div>
      )}

      {/* print() output from the strategy */}
      {status === "success" && pythonStdout != null && pythonStdout.trim() !== "" && (
        <details className="border-t border-line px-4 py-1.5">
          <summary className="cursor-pointer text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-3">
            {tr("Python output")}
          </summary>
          <pre className="mt-1.5 max-h-[160px] overflow-auto whitespace-pre-wrap rounded-md border border-line bg-surface-alt p-2 font-mono text-[11px] leading-relaxed text-ink-2">
            {pythonStdout}
          </pre>
        </details>
      )}

      {/* Cost model actually used by this run */}
      {status === "success" && runCosts != null && (
        <div className="border-t border-line px-4 py-1.5 text-[10px] text-ink-3">
          <span className="font-semibold uppercase tracking-[0.08em]">{tr("Costs applied")}</span>
          {" — "}
          {formatNum(runCosts.feeBps, 2)} {tr("bps fee per side ·")}{" "}
          {formatNum(runCosts.slippageBps, 2)} {tr("bps slippage per side")}
          {runCosts.slippageBps === 0
            ? tr(" (fills assume the reference price — optimistic)")
            : ""}
        </div>
      )}

      {/* Train / test split */}
      {status === "success" && split != null && <SplitPanel split={split} />}
      {status === "success" && split == null && splitUnavailable != null && (
        <div className="border-t border-line px-4 py-2 text-[10px] leading-relaxed text-ink-3">
          <span className="font-semibold uppercase tracking-[0.08em]">
            {tr("No out-of-sample segment")}
          </span>
          {" — "}
          {tr(splitUnavailable)}
        </div>
      )}

      {/* Trades */}
      {status === "success" && trades.length > 0 && tradesExpanded && (
        <div className="border-t border-line">
            <div className="max-h-[220px] overflow-auto px-4 py-3">
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full min-w-[600px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-line bg-surface-alt text-[10px] uppercase text-ink-3">
                      <th className="px-3 py-2 font-semibold">{tr("Side")}</th>
                      <th className="px-3 py-2 font-semibold">{tr("Entry Time")}</th>
                      <th className="px-3 py-2 text-right font-semibold">{tr("Entry $")}</th>
                      <th className="px-3 py-2 font-semibold">{tr("Exit Time")}</th>
                      <th className="px-3 py-2 text-right font-semibold">{tr("Exit $")}</th>
                      <th className="px-3 py-2 text-right font-semibold">{tr("Qty")}</th>
                      <th className="px-3 py-2 text-right font-semibold">{tr("PnL")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trades.map((t, i) => {
                      const pnlPositive = typeof t.pnl === "number" && t.pnl >= 0;
                      const isLong =
                        t.side.toLowerCase() === "long" ||
                        t.side.toLowerCase() === "buy";
                      return (
                        <tr
                          key={t.id ?? i}
                          className="border-b border-line/60 transition-colors hover:bg-surface-alt"
                        >
                          <td className="px-3 py-1.5">
                            <span
                              className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold"
                              style={{
                                background: isLong ? "var(--green-bg)" : "var(--red-bg)",
                                color: isLong ? "var(--green)" : "var(--red)",
                              }}
                            >
                              {tr(t.side)}
                            </span>
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[11px] text-ink-2">
                            {formatTime(t.entryTime, lang)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums text-ink-1">
                            {formatNum(t.entryPrice)}
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[11px] text-ink-2">
                            {formatTime(t.exitTime, lang)}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums text-ink-1">
                            {t.exitPrice != null ? formatNum(t.exitPrice) : "—"}
                          </td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums text-ink-2">
                            {formatNum(t.qty, 4)}
                          </td>
                          <td
                            className="px-3 py-1.5 text-right font-mono font-semibold tabular-nums"
                            style={{ color: pnlPositive ? "var(--green)" : "var(--red)" }}
                          >
                            {typeof t.pnl === "number"
                              ? `${t.pnl >= 0 ? "+" : ""}${formatNum(t.pnl)}`
                              : t.pnl}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
        </div>
      )}

      {/* Empty state */}
      {status === "success" && trades.length === 0 && metrics != null && (
        <p className="border-t border-line px-4 py-4 text-center text-xs text-ink-3">
          {tr("No trades in this run.")}
        </p>
      )}
      </div>
    </div>
  );
}
