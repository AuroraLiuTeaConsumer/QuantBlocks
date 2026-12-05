"use client";

/**
 * useBacktestRun — the backtest controller, lifted out of the old BacktestPanel
 * so the workspace can place its chart, trades, metrics and run controls in
 * separate columns. Behaviour is unchanged; additions are marked "workspace:".
 */

import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import type { BarItem, PaneSeriesConfig, IndicatorPaneConfig } from "@/components/strategy/MultiPaneChart";
import type { IndicatorsResponse } from "@/app/api/strategies/[id]/indicators/route";

import { isTimeframe, TIMEFRAME_MS } from "@/lib/market-data/types";
import { chartWindow, CHART_PAGE_SIZE } from "@/lib/market-data/chart-window";
import { DEFAULT_CONFIG } from "@/lib/backtest/backtest";
import { backtestSettingsSchema, type BacktestSettings } from "@/lib/backtest/settings";
import type { IndicatorSnapshot } from "@/lib/backtest/indicator-snapshot";

const POLL_INTERVAL_MS = 1500;

export type EquityPoint = { time: string; equity: number };
export type RunStatus = "idle" | "running" | "success" | "error";

export type DataQuality = {
  totalChecked: number;
  ohlcErrors: number;
  negativePrices: number;
  volumeErrors: number;
  spikeWarnings: number;
};

export type SegmentLog = {
  startTime: string;
  endTime: string;
  barCount: number;
  warmupBars: number;
  tradeCount: number;
  metrics: Record<string, unknown> | null;
};

export type SplitLog = {
  trainFraction: number;
  splitTime: string;
  train: SegmentLog;
  test: SegmentLog;
};

export type BacktestRun = {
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
    indicatorParams?: IndicatorSnapshot | null;
  } | null;
  startTime?: string | null;
  endTime?: string | null;
};

export type Trade = {
  id?: string;
  side: string;
  entryTime: string;
  entryPrice: number;
  exitTime: string | null;
  exitPrice: number | null;
  qty: number;
  pnl: number;
  reasonOpen?: unknown;
  reasonClose?: unknown;
  details?: unknown;
};

export function buildEquityCurveFromTrades(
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

export function toChartEquity(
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

export function deriveChartProps(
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
          label: group.fields.length > 1 ? `${group.name} · ${field.label}` : group.name,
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
        title: group.name,
        series: paneFields,
      });
    }
  }

  return { priceOverlays, indicatorPanes };
}


export type LatestBacktest = {
  id: string;
  status: string;
  startTime?: string | Date | null;
  endTime?: string | Date | null;
  metrics?: unknown;
  log?: unknown;
} | null;

/** A run newer than the shown result that failed (or a restart cut off). */
export type BacktestFailure = { id: string; error: string; startTime?: string | null; endTime?: string | null };

/** workspace: in-sample share of the backtest window (the rest is held out). */
const TRAIN_FRACTION_KEY = (id: string) => `qb:trainFraction:${id}`;
function loadTrainFraction(id: string): number {
  try {
    const n = Number(localStorage.getItem(TRAIN_FRACTION_KEY(id)));
    if (Number.isFinite(n) && n > 0 && n < 1) return n;
  } catch { /* ignore */ }
  return 0.7;
}

export function useBacktestRun({
  strategyId,
  strategyTimeframe = "1h",
  disableRun = false,
  latestBacktest = null,
  backtestInFlight = null,
  backtestFailed = null,
  savedSettings = {},
}: {
  strategyId: string;
  strategyTimeframe?: string;
  disableRun?: boolean;
  latestBacktest?: LatestBacktest;
  /** A newer run still going when the page loaded: polled until it finishes. */
  backtestInFlight?: { id: string } | null;
  /** A newer run that failed: reported next to the older result. */
  backtestFailed?: BacktestFailure | null;
  /** workspace: backtest setup saved on the strategy (Strategy.backtestSettings). */
  savedSettings?: BacktestSettings;
}) {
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
  const previousWindow=latestBacktest?.log as {requestedStartTime?:string;requestedEndTime?:string}|null;
  const [fromDate, setFromDateState] = useState(() => savedSettings.fromDate ?? previousWindow?.requestedStartTime?.slice(0,10) ?? daysAgoStr(90));
  const [toDate, setToDateState] = useState(() => savedSettings.toDate ?? (previousWindow?.requestedEndTime ? new Date(Date.parse(previousWindow.requestedEndTime)-1).toISOString().slice(0,10) : todayStr()));
  // String-backed so the field can be cleared while typing; parsed on submit.
  const [slippageBps, setSlippageBpsState] = useState(String(savedSettings.slippageBps ?? DEFAULT_SLIPPAGE_BPS));
  // workspace: starting capital and fees are editable and saved with the strategy.
  const [initialCapitalInput, setInitialCapitalState] = useState(String(savedSettings.initialCapital ?? DEFAULT_CONFIG.initialCapital));
  const [feeBpsInput, setFeeBpsState] = useState(String(savedSettings.feeBps ?? DEFAULT_CONFIG.feeBps));
  const [settingsStatus, setSettingsStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const settingsDirtyRef = useRef(false);
  const settingsTouched = useCallback(() => { settingsDirtyRef.current = true; }, []);
  const setFromDate = useCallback((v: string) => { settingsTouched(); setFromDateState(v); }, [settingsTouched]);
  const setToDate = useCallback((v: string) => { settingsTouched(); setToDateState(v); }, [settingsTouched]);
  const setSlippageBps = useCallback((v: string) => { settingsTouched(); setSlippageBpsState(v); }, [settingsTouched]);
  const setInitialCapital = useCallback((v: string) => { settingsTouched(); setInitialCapitalState(v); }, [settingsTouched]);
  const setFeeBps = useCallback((v: string) => { settingsTouched(); setFeeBpsState(v); }, [settingsTouched]);
  const [runCosts, setRunCosts] = useState<{ feeBps?: number; slippageBps?: number } | null>(
    null,
  );
  const [pythonWarnings, setPythonWarnings] = useState<string[]>([]);
  const [pythonStdout, setPythonStdout] = useState<string | null>(null);
  // Indicator parameters the shown run used (null for runs recorded before this existed).
  const [runIndicatorParams, setRunIndicatorParams] = useState<IndicatorSnapshot | null>(null);

  // Indicator state
  const [indicators, setIndicators] = useState<IndicatorsResponse | null>(null);
  const [activeIndicatorIds, setActiveIndicatorIds] = useState<Set<string>>(new Set());
  // workspace: configurable in-sample / out-of-sample split
  const [trainFraction, setTrainFractionState] = useState(savedSettings.trainFraction ?? 0.7);
  useEffect(() => {
    if (savedSettings.trainFraction == null) setTrainFractionState(loadTrainFraction(strategyId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strategyId]);
  const setTrainFraction = useCallback((v: number) => {
    settingsDirtyRef.current = true;
    setTrainFractionState(v);
    try { localStorage.setItem(TRAIN_FRACTION_KEY(strategyId), String(v)); } catch { /* ignore */ }
  }, [strategyId]);
  const [runStartedAt, setRunStartedAt] = useState<string | null>(null);
  const indicatorsRequestRef = useRef(0);

  const polledIdRef = useRef<string | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
    polledIdRef.current = null;
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current);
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
    setStatus("idle");
    setIndicators(null);
    setSplit(null);
    setSplitUnavailable(null);
    setRunCosts(null);
    setPythonWarnings([]);
    setPythonStdout(null);
  }, [strategyTimeframe, stopPolling]);

  // Slippage is a per-strategy preference, read on the client only.
  // A value saved on the strategy wins over the older browser-local preference.
  useEffect(() => {
    if (savedSettings.slippageBps == null) setSlippageBpsState(loadSlippage(strategyId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [strategyId]);

  // workspace: the setup the next run will use, validated. Invalid input is
  // reported instead of silently replaced with a default.
  const parsedCapital = Number(initialCapitalInput);
  const parsedFee = Number(feeBpsInput);
  const settingsCheck = backtestSettingsSchema.safeParse({
    initialCapital: initialCapitalInput.trim() === "" ? undefined : parsedCapital,
    feeBps: feeBpsInput.trim() === "" ? undefined : parsedFee,
    slippageBps: parseSlippage(slippageBps),
    ...(fromDate && { fromDate }),
    ...(toDate && { toDate }),
    trainFraction,
  });
  const settingsInvalid = settingsCheck.success ? null : settingsCheck.error.issues.map((i) => `${i.path.join(".") || "setup"}: ${i.message}`).join("; ");
  const currentSettings: BacktestSettings = settingsCheck.success ? settingsCheck.data : {};
  const settingsKey = settingsCheck.success ? JSON.stringify(settingsCheck.data) : null;

  // Save setup changes to the strategy (debounced) so they survive reloads and
  // the AI builder sees what the user sees.
  useEffect(() => {
    if (!settingsDirtyRef.current || !settingsKey) return;
    const timer = setTimeout(async () => {
      setSettingsStatus("saving");
      try {
        const res = await fetch(`/api/strategies/${strategyId}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: settingsKey === null ? "{}" : JSON.stringify({ backtestSettings: JSON.parse(settingsKey) }),
        });
        if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
        setSettingsError(null);
        setSettingsStatus("saved");
      } catch (e) {
        setSettingsError(e instanceof Error ? e.message : String(e));
        setSettingsStatus("error");
      }
    }, 600);
    return () => clearTimeout(timer);
  }, [settingsKey, strategyId]);

  /** Apply a setup patch (e.g. from the AI builder) to the form; it is then saved. */
  const applySettings = useCallback((patch: BacktestSettings) => {
    settingsDirtyRef.current = true;
    if (patch.initialCapital != null) setInitialCapitalState(String(patch.initialCapital));
    if (patch.feeBps != null) setFeeBpsState(String(patch.feeBps));
    if (patch.slippageBps != null) setSlippageBpsState(String(patch.slippageBps));
    if (patch.fromDate) setFromDateState(patch.fromDate);
    if (patch.toDate) setToDateState(patch.toDate);
    if (patch.trainFraction != null) setTrainFractionState(patch.trainFraction);
  }, []);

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
    const params = new URLSearchParams({ timeframe, limit: String(CHART_PAGE_SIZE) });
    if (startTime) params.set("start", startTime);
    if (endTime) {
      // Convert the inclusive page end to the API's exclusive upper bound.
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
    const params = new URLSearchParams({ timeframe, limit: String(CHART_PAGE_SIZE) });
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
  // A saved run restored on mount loads its own bars, so the first preview
  // fetch would be thrown away: skip it.
  const restoreOnMountRef = useRef(!!latestBacktest?.id);
  useEffect(() => {
    if (restoreOnMountRef.current) { restoreOnMountRef.current = false; return; }
    if (runStrategyIdRef.current !== null) return; // backtest in progress — don't clobber
    void fetchBars(strategyId, chartTimeframeRef.current);
    void fetchIndicators(strategyId, chartTimeframeRef.current);
  }, [strategyId, strategyTimeframe, fetchBars, fetchIndicators]);

  const loadChartPage = useCallback((page: number, timeframe = chartTimeframeRef.current) => {
    const range = completedRangeRef.current;
    const executionTf = runStrategyTimeframeRef.current ?? strategyTimeframeRef.current;
    const end = range?.endTime && isTimeframe(executionTf)
      ? new Date(Date.parse(range.endTime) + TIMEFRAME_MS[executionTf] - 1).toISOString()
      : range?.endTime;
    const window = range?.startTime && end ? chartWindow(range.startTime, end, timeframe, page) : null;
    setBars(undefined);
    setIndicators(null);
    const sid = range?.strategyId ?? strategyIdRef.current;
    void fetchBars(sid, timeframe, window?.start ?? range?.startTime, window?.end ?? range?.endTime);
    void fetchIndicators(sid, timeframe, window?.start ?? range?.startTime, window?.end ?? range?.endTime);
  }, [fetchBars, fetchIndicators]);

  const handleChartTimeframeChange = useCallback((timeframe: string) => {
    if (timeframe === chartTimeframeRef.current) return;
    chartTimeframeRef.current = timeframe;
    setChartTimeframe(timeframe);
    loadChartPage(0, timeframe);
  }, [loadChartPage]);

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
      setRunIndicatorParams(run.log?.indicatorParams ?? null);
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
      loadChartPage(0, tf);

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
    [fetchTrades, loadChartPage]
  );

  const pendingKey = `qb:pendingBacktest:${strategyId}:${strategyTimeframe}`;
  const pollRun = useCallback(
    async (rid: string) => {
      const res = await fetch(`/api/backtests/${rid}?display=1`).catch(() => null);
      if (!res || !mountedRef.current || polledIdRef.current !== rid) return;
      if (res.status === 404) {
        stopPolling();
        sessionStorage.removeItem(pendingKey);
        setError("Backtest run not found");
        setStatus("error");
        return;
      }
      if (!res.ok) return;
      const run: BacktestRun | null = await res.json().catch(() => null);
      if (!run || polledIdRef.current !== rid) return;
      const isDone =
        run.status === "finished" ||
        run.status === "completed" ||
        run.status === "success";
      const isFail = run.status === "error" || run.status === "failed";
      if (isDone || isFail) sessionStorage.removeItem(pendingKey);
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
    [stopPolling, handleRunComplete, pendingKey]
  );

  const startPolling = useCallback(
    (rid: string) => {
      stopPolling();
      polledIdRef.current = rid;
      const tick = async () => {
        await pollRun(rid);
        if (polledIdRef.current === rid) {
          pollTimerRef.current = setTimeout(tick, POLL_INTERVAL_MS);
        }
      };
      void tick();
    },
    [stopPolling, pollRun]
  );

  function getRunOptions(){
    const end = toDate ? new Date(toDate) : null;
    if(end)end.setUTCDate(end.getUTCDate()+1);
    return {slippageBps:parseSlippage(slippageBps),trainFraction,
      ...(currentSettings.initialCapital != null && {initialCapital:currentSettings.initialCapital}),
      ...(currentSettings.feeBps != null && {feeBps:currentSettings.feeBps}),
      ...(fromDate && {startTime:new Date(fromDate).toISOString()}),...(end && {endTime:end.toISOString()})};
  }
  const handleRunBacktest = async () => {
    if (disableRun) return;
    if (settingsInvalid) { setError(`Fix the backtest setup first — ${settingsInvalid}`); setStatus("error"); return; }
    setRunStartedAt(new Date().toISOString());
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
    setStatus("running");
    setIndicators(null);
    setSplit(null);
    setSplitUnavailable(null);
    setRunCosts(null);
    setPythonWarnings([]);
    setPythonStdout(null);

    try {
      const body = getRunOptions();
      saveSlippage(strategyId, String(parseSlippage(slippageBps)));
      const res = await fetch(`/api/strategies/${strategyId}/backtests`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Prefer: "respond-async" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({ error: res.status === 504 ? "The backtest request timed out." : `HTTP ${res.status} ${res.statusText}` }))) as BacktestRun & {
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

  // Resume a run that was still going when the page loaded, rather than
  // showing the older completed run as if it were the latest. The server
  // knows (a tab-local record would miss runs started in another tab or
  // before a restart).
  const resumedRef = useRef<string | null>(null);
  useEffect(() => {
    const pending = backtestInFlight?.id;
    if (!pending || resumedRef.current === pending) return;
    resumedRef.current = pending;
    runStrategyIdRef.current = strategyId;
    runStrategyTimeframeRef.current = strategyTimeframe;
    setRunId(pending);
    setStatus("running");
    startPolling(pending);
  }, [backtestInFlight?.id, strategyId, strategyTimeframe, startPolling]);

  const restoredRef = useRef<string | null>(null);
  useEffect(() => {
    const latest = latestBacktest;
    if (!latest?.id || restoredRef.current === latest.id) return;
    if (runStrategyIdRef.current !== null) return;
    restoredRef.current = latest.id;
    const run: BacktestRun = {
      id: latest.id,
      status: latest.status,
      metrics: (latest.metrics ?? null) as BacktestRun["metrics"],
      log: (latest.log ?? null) as BacktestRun["log"],
      startTime: latest.startTime ? new Date(latest.startTime).toISOString() : null,
      endTime: latest.endTime ? new Date(latest.endTime).toISOString() : null,
    };
    setRunId(latest.id);
    runStrategyIdRef.current = strategyId;
    runStrategyTimeframeRef.current = strategyTimeframe;
    handleRunComplete(run, latest.id);
  }, [latestBacktest, strategyId, strategyTimeframe, handleRunComplete]);

  // A newer run failed (or a restart cut it off): say so next to the older result.
  const failureShownRef = useRef<string | null>(null);
  useEffect(() => {
    const f = backtestFailed;
    if (!f || backtestInFlight || failureShownRef.current === f.id) return;
    failureShownRef.current = f.id;
    const range = f.startTime && f.endTime ? ` (${f.startTime.slice(0, 10)} → ${f.endTime.slice(0, 10)})` : "";
    setError(latestBacktest?.id
      ? `The latest backtest${range} failed: ${f.error} The results shown are from the run before it.`
      : `The latest backtest${range} failed: ${f.error}`);
    setStatus("error");
  }, [backtestFailed, backtestInFlight, latestBacktest?.id]);

  const latestBar = bars?.[bars.length - 1];
  const previousBar = bars && bars.length > 1 ? bars[bars.length - 2] : undefined;

  return {
    status, runId, metrics, split, splitUnavailable, equityCurve, trades,
    bars, barsUnavailable, barsLoading, chartTimeframe, error, dataSourceLabel,
    fromDate, setFromDate, toDate, setToDate, slippageBps, setSlippageBps, runCosts,
    initialCapitalInput, setInitialCapital, feeBpsInput, setFeeBps,
    initialCapital: currentSettings.initialCapital ?? DEFAULT_CONFIG.initialCapital,
    feeBps: currentSettings.feeBps ?? DEFAULT_CONFIG.feeBps,
    settings: currentSettings, settingsInvalid, settingsStatus, settingsError, applySettings,
    pythonWarnings, pythonStdout, runIndicatorParams, indicators, activeIndicatorIds, toggleIndicator,
    priceOverlays, indicatorPanes, trainFraction, setTrainFraction, runStartedAt,
    latestBar, previousBar, chartRange: completedRangeRef.current,
    runWindow: runWindowOf(completedRangeRef.current, runStrategyTimeframeRef.current ?? strategyTimeframe),
    run: handleRunBacktest, runOptions:getRunOptions(),
    setChartTimeframe: handleChartTimeframeChange,
    canRun: !disableRun && status !== "running",
  };
}

export type BacktestController = ReturnType<typeof useBacktestRun>;

/** The scored backtest window: first candle open to last candle close (ISO). */
function runWindowOf(range: { startTime: string | null; endTime: string | null } | null, timeframe: string) {
  if (!range?.startTime || !range.endTime) return null;
  const close = Date.parse(range.endTime) + (isTimeframe(timeframe) ? TIMEFRAME_MS[timeframe] : 0) - 1;
  return { start: range.startTime, end: new Date(close).toISOString() };
}
