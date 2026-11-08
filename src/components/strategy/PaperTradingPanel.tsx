"use client";

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import {
  MultiPaneChart,
  type MultiPaneChartHandle,
  type ChartMarker,
  type BarItem,
  type PaneSeriesConfig,
  type IndicatorPaneConfig,
} from "./MultiPaneChart";
import type { IndicatorsResponse } from "@/app/api/strategies/[id]/indicators/route";
import { usePaperStream } from "./usePaperStream";
import { formatInstrumentLabel } from "./format";
import { ChartIntervalSelector } from "./ChartIntervalSelector";
import { isTimeframe, TIMEFRAME_MS } from "@/lib/market-data/types";

const POLL_SESSION_MS = 1000;
const POLL_TRADES_MS = 3000;

type Position = {
  side: "long" | "short" | null;
  qty: number;
  entryPrice: number | null;
};

type SessionSnapshot = {
  id: string;
  strategyId: string;
  status: "idle" | "running" | "stopped" | "error";
  instrument: string;
  timeframe: string;
  lastPrice: number;
  equity: number;
  realizedPnl: number;
  unrealizedPnl: number;
  position: Position;
  useRealBars: boolean;
  barCursor: string | null;
  startedAt: string | null;
  updatedAt: string;
  mode?: string;
  replaySpeed?: number | null;
  metrics?: {
    totalReturnPct: number;
    netPnl: number;
    maxDrawdownPct: number;
    winRate: number;
    numberOfTrades: number;
    sharpe: number;
    sortino: number;
    calmar: number;
    benchmarkReturnPct: number;
    fundingCostPaid: number;
  };
  metricsHistoryAvailable?: boolean;
  lastBar?: {
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    equity?: number;
    indicators?: Record<string, number | null>;
  };
  bars?: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    equity?: number;
    indicators?: Record<string, number | null>;
  }>;
};

type PaperTrade = {
  id: string;
  side: string;
  qty: number;
  entryTime: string;
  entryPrice: number;
  exitTime: string | null;
  exitPrice: number | null;
  pnl: number;
};

/** Parse JSON from a fetch Response without throwing on empty/non-JSON bodies. */
async function safeJson(res: Response): Promise<Record<string, unknown>> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function toUTCSec(date: string | Date): number {
  return Math.floor(new Date(date).getTime() / 1000);
}

function formatNum(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return v.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function formatPct(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return String(iso);
  }
}

function pnlColor(v: number): string {
  if (v > 0) return "var(--green)";
  if (v < 0) return "var(--red)";
  return "var(--text-2)";
}

function displayWindowOptions(snap: SessionSnapshot, displayTimeframe: string) {
  const executionMs = isTimeframe(snap.timeframe)
    ? TIMEFRAME_MS[snap.timeframe]
    : 0;
  const displayMs = isTimeframe(displayTimeframe)
    ? TIMEFRAME_MS[displayTimeframe]
    : 0;
  const hasProcessedBar = Boolean(snap.lastBar || snap.bars?.length);
  return {
    endOffsetMs: hasProcessedBar ? executionMs : 0,
    forceResample: displayMs > executionMs && executionMs > 0,
  };
}

function StatCard({
  label,
  value,
  color,
}: {
  label: string;
  value: string;
  color?: string;
}) {
  return (
    <div className="flex min-w-[76px] flex-col">
      <span className="text-[10px] font-bold uppercase tracking-[0.08em] text-ink-3">
        {label}
      </span>
      <span
        className="mt-0.5 font-mono text-[13px] font-semibold tabular-nums"
        style={{ color: color ?? "var(--text-1)" }}
      >
        {value}
      </span>
    </div>
  );
}

export function PaperTradingPanel({
  strategyId,
  strategyInstrument,
  strategyTimeframe = "1h",
  disableRun = false,
  activeTab = "paper",
  onSessionBusyChange,
  onTabChange,
}: {
  strategyId: string;
  strategyInstrument?: string;
  strategyTimeframe?: string;
  disableRun?: boolean;
  activeTab?: "backtest" | "paper";
  onSessionBusyChange?: (busy: boolean) => void;
  onTabChange?: (tab: "backtest" | "paper") => void;
}) {
  const [session, setSession] = useState<SessionSnapshot | null>(null);
  const [trades, setTrades] = useState<PaperTrade[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [restoring, setRestoring] = useState(true);
  const [replayFrom, setReplayFrom] = useState("");
  const [replaySpeed, setReplaySpeed] = useState<string>(""); // "" = realtime
  const [chartTimeframe, setChartTimeframe] = useState(strategyTimeframe);
  const [chartBarsLoading, setChartBarsLoading] = useState(false);
  const [chartBarsUnavailable, setChartBarsUnavailable] = useState(false);
  const [tradesExpanded, setTradesExpanded] = useState(false);
  const [indicators, setIndicators] = useState<IndicatorsResponse | null>(null);
  const [activeIndicatorIds, setActiveIndicatorIds] = useState<Set<string>>(new Set());
  const [indicatorDropdownOpen, setIndicatorDropdownOpen] = useState(false);

  const mountedRef = useRef(true);
  const sessionPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const tradePollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const indicatorsRequestRef = useRef(0);

  const chartRef = useRef<MultiPaneChartHandle>(null);
  const lastEquityTimeRef = useRef(0);
  const seenTradeIdsRef = useRef(new Set<string>());
  const seenExitIdsRef = useRef(new Set<string>());
  const allMarkersRef = useRef<ChartMarker[]>([]);
  const chartTimeframeRef = useRef(strategyTimeframe);
  const chartBarsRequestRef = useRef(0);
  const lastDisplayCursorRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (sessionPollRef.current) clearInterval(sessionPollRef.current);
      if (tradePollRef.current) clearInterval(tradePollRef.current);
    };
  }, []);

  const appendFromSnapshot = useCallback((snap: SessionSnapshot) => {
    const chart = chartRef.current;
    if (!chart) return;
    const bars = snap.bars?.length ? snap.bars : snap.lastBar ? [snap.lastBar] : [];
    if (bars.length > 0) {
      let latestTime = lastEquityTimeRef.current;
      for (const bar of bars) {
        if (bar.time > latestTime) {
          if (chartTimeframeRef.current === snap.timeframe) {
            chart.appendBar(bar);
            // Indicator points are candle-aligned to the session's execution
            // timeframe — only stream them when the chart shows that same timeframe.
            if (bar.indicators) {
              for (const [seriesId, value] of Object.entries(bar.indicators)) {
                if (value != null) {
                  chart.appendIndicatorPoint(seriesId, { time: bar.time, value });
                }
              }
            }
          }
          chart.appendEquity({ time: bar.time, value: bar.equity ?? snap.equity });
          latestTime = bar.time;
        }
      }
      if (latestTime > lastEquityTimeRef.current) {
        lastEquityTimeRef.current = latestTime;
      }
    } else {
      // No bar yet (e.g. start snapshot before first poll bar) — append equity
      // only so the series stays current without planting a wrong-priced candle.
      const time = snap.barCursor ? toUTCSec(snap.barCursor) : toUTCSec(snap.updatedAt);
      if (time > lastEquityTimeRef.current) {
        chart.appendEquity({ time, value: snap.equity });
        // Do not advance lastEquityTimeRef — the first real bar at barCursor
        // must still be allowed to append its candle.
      }
    }
  }, []);

  // `anchor` (the session's barCursor) caps the seeded window so it never
  // extends past the first bar the live replay will append — otherwise the
  // candlestick series ends up seeded with bars newer than the replay,
  // and the first appendBar() throws "Cannot update oldest data" on every
  // poll forever, freezing the chart while the session keeps running.
  const fetchAndSeedBars = useCallback(async (
    stratId: string,
    timeframe: string,
    anchor?: string | null,
    replace = false,
    endOffsetMs = 0,
    forceResample = false,
  ) => {
    const requestId = ++chartBarsRequestRef.current;
    setChartBarsLoading(true);
    try {
      const params = new URLSearchParams({ timeframe, limit: "500" });
      if (anchor) {
        const anchorTime = new Date(anchor).getTime();
        params.set(
          "end",
          endOffsetMs > 0 && Number.isFinite(anchorTime)
            ? new Date(anchorTime + endOffsetMs).toISOString()
            : anchor,
        );
      }
      if (forceResample) params.set("resample", "true");
      const res = await fetch(`/api/strategies/${stratId}/bars?${params.toString()}`);
      if (
        !mountedRef.current ||
        requestId !== chartBarsRequestRef.current ||
        chartTimeframeRef.current !== timeframe
      ) return;
      if (!res.ok) {
        setChartBarsUnavailable(true);
        return;
      }
      const data = await res.json();
      if (
        Array.isArray(data) &&
        mountedRef.current &&
        requestId === chartBarsRequestRef.current &&
        chartTimeframeRef.current === timeframe
      ) {
        const nextBars = data as BarItem[];
        if (replace) chartRef.current?.replaceBars(nextBars);
        else chartRef.current?.initBars(nextBars);
        setChartBarsUnavailable(nextBars.length === 0);
      }
    } catch {
      // bars are optional context — proceed without
      if (mountedRef.current && requestId === chartBarsRequestRef.current) {
        setChartBarsUnavailable(true);
      }
    } finally {
      if (mountedRef.current && requestId === chartBarsRequestRef.current) {
        setChartBarsLoading(false);
      }
    }
  }, []);

  // ── Indicator helpers ──────────────────────────────────────

  function loadActiveIds(stratId: string, allNodeIds: string[]): Set<string> {
    try {
      const raw = localStorage.getItem(`qb:indicatorPanes:${stratId}`);
      if (raw) {
        const parsed = JSON.parse(raw) as string[];
        if (Array.isArray(parsed)) return new Set(parsed);
      }
    } catch { /* ignore */ }
    return new Set(allNodeIds);
  }

  function saveActiveIds(stratId: string, ids: Set<string>): void {
    try {
      localStorage.setItem(`qb:indicatorPanes:${stratId}`, JSON.stringify([...ids]));
    } catch { /* ignore */ }
  }

  function deriveChartProps(
    ind: IndicatorsResponse | null,
    activeIds: Set<string>,
  ): { priceOverlays: PaneSeriesConfig[]; indicatorPanes: IndicatorPaneConfig[] } {
    if (!ind || ind.indicators.length === 0) return { priceOverlays: [], indicatorPanes: [] };
    const priceOverlays: PaneSeriesConfig[] = [];
    const indicatorPanes: IndicatorPaneConfig[] = [];
    for (const group of ind.indicators) {
      if (!activeIds.has(group.nodeId)) continue;
      if (group.pane === "overlay") {
        for (const field of group.fields) {
          priceOverlays.push({
            seriesId: field.seriesId,
            label: field.label,
            type: field.seriesType,
            color: field.color,
            data: ind.times
              .map((t, i) => ({ time: t, value: field.values[i] }))
              .filter((p): p is { time: number; value: number } => p.value != null),
          });
        }
      } else {
        indicatorPanes.push({
          paneId: group.nodeId,
          series: group.fields.map((field) => ({
            seriesId: field.seriesId,
            label: field.label,
            type: field.seriesType,
            color: field.color,
            data: ind.times
              .map((t, i) => ({ time: t, value: field.values[i] }))
              .filter((p): p is { time: number; value: number } => p.value != null),
          })),
        });
      }
    }
    return { priceOverlays, indicatorPanes };
  }

  const fetchAndSeedIndicators = useCallback(async (
    stratId: string,
    timeframe: string,
    anchor?: string | null,
  ) => {
    const requestId = ++indicatorsRequestRef.current;
    try {
      const params = new URLSearchParams({ timeframe, limit: "500" });
      if (anchor) params.set("end", anchor);
      const res = await fetch(`/api/strategies/${stratId}/indicators?${params.toString()}`);
      if (!mountedRef.current || requestId !== indicatorsRequestRef.current) return;
      if (!res.ok) return;
      const data = (await res.json()) as IndicatorsResponse;
      if (!mountedRef.current || requestId !== indicatorsRequestRef.current) return;
      setIndicators(data);
      setActiveIndicatorIds((prev) => {
        if (prev.size === 0) return loadActiveIds(stratId, data.indicators.map((g) => g.nodeId));
        return prev;
      });
    } catch { /* indicators are optional — proceed without */ }
  }, []);

  const refreshDisplayBars = useCallback((snap: SessionSnapshot) => {
    const timeframe = chartTimeframeRef.current;
    if (timeframe === snap.timeframe || !snap.barCursor) return;
    const refreshKey = `${timeframe}:${snap.barCursor}`;
    if (lastDisplayCursorRef.current === refreshKey) return;
    lastDisplayCursorRef.current = refreshKey;
    const { endOffsetMs, forceResample } = displayWindowOptions(snap, timeframe);
    void fetchAndSeedBars(
      snap.strategyId,
      timeframe,
      snap.barCursor,
      true,
      endOffsetMs,
      forceResample,
    );
  }, [fetchAndSeedBars]);

  const syncMarkersFromTrades = useCallback((tradeList: PaperTrade[]) => {
    const chart = chartRef.current;
    if (!chart) return;
    let changed = false;
    for (const t of tradeList) {
      const isLong = t.side === "long";
      // Entry marker — add once per trade id
      if (!seenTradeIdsRef.current.has(t.id)) {
        seenTradeIdsRef.current.add(t.id);
        changed = true;
        allMarkersRef.current.push({
          time: toUTCSec(t.entryTime),
          position: isLong ? "belowBar" : "aboveBar",
          shape: isLong ? "arrowUp" : "arrowDown",
          color: isLong ? "#089981" : "#f23645",
          text: isLong ? "Long" : "Short",
        });
      }
      // Exit marker — added separately so a trade first seen as open
      // gets its exit marker on the next poll when exitTime is populated
      if (t.exitTime && !seenExitIdsRef.current.has(t.id)) {
        seenExitIdsRef.current.add(t.id);
        changed = true;
        allMarkersRef.current.push({
          time: toUTCSec(t.exitTime),
          position: isLong ? "aboveBar" : "belowBar",
          shape: isLong ? "arrowDown" : "arrowUp",
          color: "#94a3b8",
          text: "Exit",
        });
      }
    }
    if (changed) chart.setMarkers(allMarkersRef.current);
  }, []);

  const resetChart = useCallback(() => {
    chartRef.current?.reset();
    lastEquityTimeRef.current = 0;
    seenTradeIdsRef.current.clear();
    seenExitIdsRef.current.clear();
    allMarkersRef.current = [];
    lastDisplayCursorRef.current = null;
    setChartBarsUnavailable(false);
    setIndicators(null);
    setActiveIndicatorIds(new Set());
    indicatorsRequestRef.current += 1;
  }, []);

  const handleChartTimeframeChange = useCallback(async (timeframe: string) => {
    if (timeframe === chartTimeframeRef.current) return;
    chartTimeframeRef.current = timeframe;
    lastDisplayCursorRef.current = null;
    setChartTimeframe(timeframe);
    const snap = session;
    if (!snap) return;
    const { endOffsetMs, forceResample } = displayWindowOptions(snap, timeframe);

    await fetchAndSeedBars(
      snap.strategyId,
      timeframe,
      snap.barCursor,
      true,
      timeframe !== snap.timeframe ? endOffsetMs : 0,
      timeframe !== snap.timeframe && forceResample,
    );
    if (!mountedRef.current || timeframe !== snap.timeframe) return;
    const latestBar = [...(snap.bars ?? []), ...(snap.lastBar ? [snap.lastBar] : [])]
      .sort((a, b) => a.time - b.time)
      .at(-1);
    if (latestBar) {
      chartRef.current?.appendBar(latestBar);
      setChartBarsUnavailable(false);
    }
  }, [fetchAndSeedBars, session]);

  const stopPolling = useCallback(() => {
    if (sessionPollRef.current) {
      clearInterval(sessionPollRef.current);
      sessionPollRef.current = null;
    }
    if (tradePollRef.current) {
      clearInterval(tradePollRef.current);
      tradePollRef.current = null;
    }
  }, []);

  // SSE push: when NEXT_PUBLIC_PAPER_STREAM is enabled, receive snapshots
  // without waiting for the next poll interval. The poll loop remains active
  // as a fallback — if SSE is off or errors, streaming=false and poll owns
  // all updates. When SSE is healthy both paths fire, which is harmless.
  //
  // The engine's SessionSnapshot uses status: string (broad), while the local
  // type narrows it to a union — cast to align with the component's type.
  const streamSessionId = session?.status === "running" ? session.id : null;
  const { streaming } = usePaperStream(streamSessionId, (snap) => {
    const localSnap = snap as unknown as SessionSnapshot;
    // Mirror the poll loop's stale-state guard: a late "running" nudge must
    // not revert a session that has already reached a terminal status.
    setSession((prev) =>
      prev?.status !== "running" && localSnap.status === "running" ? prev : localSnap
    );
    if (localSnap.status === "running") {
      appendFromSnapshot(localSnap);
      refreshDisplayBars(localSnap);
    }
    if (localSnap.status !== "running") stopPolling();
  });
  // streaming is available for future UI indicators (e.g. a live badge).
  void streaming;

  const pollSession = useCallback(
    async (sid: string) => {
      try {
        const res = await fetch(`/api/paper/${sid}`);
        if (!res.ok || !mountedRef.current) return;
        const data = (await res.json()) as SessionSnapshot;
        if (!mountedRef.current) return;
        // Use a functional update so a stale "running" response that arrives
        // after a "stopped" response cannot revert the UI back to running.
        setSession((prev) =>
          prev?.status !== "running" && data.status === "running" ? prev : data
        );
        if (data.status === "running") {
          appendFromSnapshot(data);
          refreshDisplayBars(data);
        }
        if (data.status !== "running") stopPolling();
      } catch {
        // transient
      }
    },
    [stopPolling, appendFromSnapshot, refreshDisplayBars]
  );

  const pollTrades = useCallback(
    async (sid: string) => {
      try {
        const res = await fetch(`/api/paper/${sid}/trades`);
        if (!res.ok || !mountedRef.current) return;
        const data = await res.json();
        if (Array.isArray(data) && mountedRef.current) {
          const tradeList = data as PaperTrade[];
          setTrades(tradeList);
          syncMarkersFromTrades(tradeList);
        }
      } catch {
        // transient
      }
    },
    [syncMarkersFromTrades]
  );

  const startPolling = useCallback(
    (sid: string) => {
      stopPolling();
      pollSession(sid);
      pollTrades(sid);
      sessionPollRef.current = setInterval(() => pollSession(sid), POLL_SESSION_MS);
      tradePollRef.current = setInterval(() => pollTrades(sid), POLL_TRADES_MS);
    },
    [stopPolling, pollSession, pollTrades]
  );

  // On mount (and whenever strategyId changes), check for an existing active
  // session so the user doesn't have to click Start after a page refresh.
  useEffect(() => {
    let cancelled = false;
    setRestoring(true);
    setSession(null);
    setTrades([]);
    setTradesExpanded(false);
    chartTimeframeRef.current = strategyTimeframe;
    setChartTimeframe(strategyTimeframe);
    chartBarsRequestRef.current += 1;
    lastDisplayCursorRef.current = null;

    fetch(`/api/strategies/${strategyId}/paper/session`)
      .then(async (res) => {
        if (cancelled) return;
        if (!res.ok) { setRestoring(false); return; } // 404 → no active session
        const snap = (await res.json()) as SessionSnapshot;
        if (cancelled) return;
        setSession(snap);
        pollTrades(snap.id);
        const displayTimeframe = chartTimeframeRef.current;
        const displayOptions = displayWindowOptions(snap, displayTimeframe);
        await Promise.all([
          fetchAndSeedBars(
            snap.strategyId,
            displayTimeframe,
            snap.barCursor,
            false,
            displayTimeframe !== snap.timeframe ? displayOptions.endOffsetMs : 0,
            displayTimeframe !== snap.timeframe && displayOptions.forceResample,
          ),
          fetchAndSeedIndicators(snap.strategyId, displayTimeframe, snap.barCursor),
        ]);
        if (cancelled) return;
        appendFromSnapshot(snap);
        if (snap.status === "running") startPolling(snap.id);
        setRestoring(false);
      })
      .catch(() => { if (!cancelled) setRestoring(false); });

    return () => { cancelled = true; };
  }, [strategyId, strategyTimeframe, startPolling, pollTrades, fetchAndSeedBars, appendFromSnapshot, fetchAndSeedIndicators]);

  const handleStart = async () => {
    setError(null);
    setLoading(true);
    setRestoring(false);
    resetChart();
    try {
      const body: Record<string, unknown> = { useRealBars: true };
      if (replayFrom) body.replayFrom = replayFrom;
      const speedNum = Number(replaySpeed);
      if (replaySpeed && Number.isFinite(speedNum) && speedNum > 0)
        body.replaySpeed = speedNum;
      const res = await fetch(`/api/strategies/${strategyId}/paper/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await safeJson(res);
      if (!mountedRef.current) return;
      if (!res.ok) {
        // 409 means a running session with different settings already exists.
        // The response includes its sessionId. Attach to it so the Stop controls
        // appear and the user can reconfigure rather than seeing a dead-end error.
        if (res.status === 409 && typeof data.sessionId === "string") {
          const existingId = data.sessionId;
          setError(
            (data.error as string | undefined) ??
              "A session is already running. Stop it to change settings."
          );
          setLoading(false);
          try {
            const snapRes = await fetch(`/api/paper/${existingId}`);
            if (snapRes.ok && mountedRef.current) {
              const snap = (await snapRes.json()) as SessionSnapshot;
              if (mountedRef.current) {
                setSession(snap);
                const displayTimeframe = chartTimeframeRef.current;
                const displayOptions = displayWindowOptions(snap, displayTimeframe);
                await Promise.all([
                  fetchAndSeedBars(
                    snap.strategyId,
                    displayTimeframe,
                    snap.barCursor,
                    false,
                    displayTimeframe !== snap.timeframe ? displayOptions.endOffsetMs : 0,
                    displayTimeframe !== snap.timeframe && displayOptions.forceResample,
                  ),
                  fetchAndSeedIndicators(snap.strategyId, displayTimeframe, snap.barCursor),
                ]);
                if (!mountedRef.current) return;
                appendFromSnapshot(snap);
                if (snap.status === "running") startPolling(snap.id);
              }
            }
          } catch {
            // ignore — error message already shown
          }
          return;
        }
        setError((data.error as string | undefined) ?? "Failed to start");
        setLoading(false);
        return;
      }
      const snap = data as unknown as SessionSnapshot;
      setSession(snap);
      setTrades([]);
      setTradesExpanded(false);
      setLoading(false);
      const displayTimeframe = chartTimeframeRef.current;
      const displayOptions = displayWindowOptions(snap, displayTimeframe);
      await Promise.all([
        fetchAndSeedBars(
          strategyId,
          displayTimeframe,
          snap.barCursor,
          false,
          displayTimeframe !== snap.timeframe ? displayOptions.endOffsetMs : 0,
          displayTimeframe !== snap.timeframe && displayOptions.forceResample,
        ),
        fetchAndSeedIndicators(strategyId, displayTimeframe, snap.barCursor),
      ]);
      if (!mountedRef.current) return;
      appendFromSnapshot(snap);
      if (snap.status === "running") startPolling(snap.id);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : "Network error");
        setLoading(false);
      }
    }
  };

  const handleStop = async () => {
    if (!session) return;
    setError(null);
    try {
      const res = await fetch(`/api/paper/${session.id}/stop`, { method: "POST" });
      const data = await safeJson(res);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setError((data.error as string | undefined) ?? "Failed to stop");
        return;
      }
      setSession(data as unknown as SessionSnapshot);
      stopPolling();
      pollTrades(session.id);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : "Network error");
      }
    }
  };

  const handleReset = async () => {
    if (!session) return;
    setError(null);
    try {
      const res = await fetch(`/api/paper/${session.id}/reset`, { method: "POST" });
      const data = await safeJson(res);
      if (!mountedRef.current) return;
      if (!res.ok) {
        setError((data.error as string | undefined) ?? "Failed to reset");
        return;
      }
      setSession(data as unknown as SessionSnapshot);
      setTrades([]);
      setTradesExpanded(false);
      stopPolling();
      resetChart();
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : "Network error");
      }
    }
  };

  const status = session?.status ?? "idle";
  const isRunning = status === "running";

  useEffect(() => {
    onSessionBusyChange?.(isRunning || loading);
  }, [isRunning, loading, onSessionBusyChange]);

  const canStart = !isRunning && !disableRun && !loading;
  const canStop = isRunning;
  const canReset = session != null && !isRunning;

  const statusStyle = (() => {
    switch (status) {
      case "running":
        return { bg: "var(--accent-bg)", color: "var(--accent)", border: "rgba(124,58,237,0.22)" };
      case "stopped":
        return { bg: "var(--warn-bg)", color: "var(--amber)", border: "rgba(217,119,6,0.24)" };
      case "error":
        return { bg: "var(--red-bg)", color: "var(--red)", border: "rgba(242,54,69,0.22)" };
      default:
        return { bg: "var(--surface-2)", color: "var(--text-2)", border: "var(--border)" };
    }
  })();

  const showChart = session != null && status !== "idle";
  const paperMetrics = session?.metrics;

  // Memoize so the derived arrays keep a stable identity across unrelated
  // re-renders (paper polling updates state every tick). Without this, the
  // MultiPaneChart streaming effect — keyed on [priceOverlays, indicatorPanes]
  // — would tear down and rebuild every indicator pane on each render.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const { priceOverlays, indicatorPanes } = useMemo(
    () => deriveChartProps(indicators, activeIndicatorIds),
    [indicators, activeIndicatorIds],
  );

  const toggleIndicator = (nodeId: string) => {
    setActiveIndicatorIds((prev) => {
      const next = new Set(prev);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      saveActiveIds(strategyId, next);
      return next;
    });
  };

  const closedTrades = trades.filter((trade) => trade.exitTime != null);
  const tradeCount = Math.max(
    paperMetrics?.numberOfTrades ?? 0,
    closedTrades.length,
  );
  const winRate = closedTrades.length > 0
    ? closedTrades.filter((trade) => trade.pnl > 0).length / closedTrades.length
    : paperMetrics?.winRate;
  const latestBar = [...(session?.bars ?? []), ...(session?.lastBar ? [session.lastBar] : [])]
    .sort((a, b) => a.time - b.time)
    .at(-1);
  const instrumentLabel = formatInstrumentLabel(session?.instrument ?? strategyInstrument);
  const statusLabel =
    status === "running"
      ? `Running${session?.replaySpeed != null ? ` · ${session.replaySpeed}x` : ""}`
      : status === "stopped"
      ? "Stopped"
      : status === "error"
      ? "Error"
      : "Idle";

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      {/* Instrument header */}
      <div className="flex h-[60px] shrink-0 items-center justify-between border-b border-line px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent text-[12px] font-bold text-white">
            P
          </span>
          <span className="shrink-0 text-[15px] font-bold text-ink-1">{instrumentLabel}</span>
          <span className="text-xs text-ink-3">· {chartTimeframe} · Paper</span>
          {session && (
            <div className="hidden items-center gap-3 font-mono text-xs tabular-nums md:flex">
              {latestBar ? (
                <>
                  <span>O {formatNum(latestBar.open, 4)}</span>
                  <span>H {formatNum(latestBar.high, 4)}</span>
                  <span>L {formatNum(latestBar.low, 4)}</span>
                  <span>C {formatNum(latestBar.close, 4)}</span>
                </>
              ) : (
                <span>Price {formatNum(session.lastPrice, 4)}</span>
              )}
              <span style={{ color: pnlColor(session.unrealizedPnl) }}>
                UPL {session.unrealizedPnl >= 0 ? "+" : ""}
                {formatNum(session.unrealizedPnl)}
              </span>
            </div>
          )}
        </div>
        <div className="flex items-center gap-2">
          {indicators && indicators.indicators.length > 0 && (
            <div className="relative">
              <button
                type="button"
                onClick={() => setIndicatorDropdownOpen((o) => !o)}
                className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-[11px] font-semibold text-ink-2 hover:bg-surface-alt"
              >
                Indicators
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
                          {group.pane === "overlay" ? "overlay" : "pane"}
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
            onChange={(timeframe) => void handleChartTimeframeChange(timeframe)}
            loading={chartBarsLoading}
            compact
          />
        </div>
      </div>

      {/* Chart area */}
      <div className="relative min-h-0 flex-1 overflow-hidden">
        {showChart && (
          <div className="h-full">
            {chartBarsUnavailable && (
              <p className="border-b border-line px-4 py-1 text-[11px] text-warn">
                No market bars are available for the selected price interval.
              </p>
            )}
            <MultiPaneChart
              ref={chartRef}
              mode="paper"
              streaming
              fitHeight
              heightTop={420}
              heightBottom={150}
              priceOverlays={priceOverlays}
              indicatorPanes={indicatorPanes}
            />
          </div>
        )}

        {restoring && !session && (
          <div className="flex h-full items-center justify-center gap-2 px-4 text-xs text-ink-3">
            <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-line-strong border-t-accent" />
            Checking for active session…
          </div>
        )}

        {!restoring && status === "idle" && !session && (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-accent-bg">
              <span className="text-base text-accent">◉</span>
            </div>
            <div className="text-[13px] font-semibold text-ink-2">
              Paper trading not active
            </div>
            <div className="text-[11px] text-ink-3">
              Replays real candles from TimescaleDB
            </div>
          </div>
        )}

        {isRunning && trades.length === 0 && (
          <div className="pointer-events-none absolute inset-x-0 top-24 flex justify-center">
            <div className="flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-xs text-ink-2 shadow-card">
              <span className="h-2 w-2 animate-soft-pulse rounded-full bg-accent" />
              Waiting for trades…
            </div>
          </div>
        )}
      </div>

      {/* Bottom bar: tabs, status, controls, metrics */}
      <div className="shrink-0 border-t border-line bg-surface">
        <div className="flex min-h-[54px] items-center gap-3 overflow-x-auto whitespace-nowrap px-4 py-2">
          <div className="flex h-10 shrink-0 items-end gap-1">
            {(["backtest", "paper"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => onTabChange?.(t)}
                className={`flex h-full items-center gap-1.5 border-b-2 px-2.5 text-sm font-semibold transition ${
                  activeTab === t
                    ? "border-accent text-ink-1"
                    : "border-transparent text-ink-3 hover:text-ink-2"
                }`}
              >
                {t === "paper" && isRunning && (
                  <span className="h-1.5 w-1.5 rounded-full bg-accent animate-soft-pulse" />
                )}
                {t === "backtest" ? "Backtest" : "Paper Trading"}
              </button>
            ))}
          </div>

          <span
            className="inline-flex max-w-[240px] shrink items-center gap-1.5 truncate rounded-full border px-2.5 py-1 text-[11px] font-semibold"
            style={{
              background: statusStyle.bg,
              borderColor: statusStyle.border,
              color: statusStyle.color,
            }}
          >
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current" />
            <span className="truncate">{statusLabel}</span>
          </span>

          {trades.length > 0 && (
            <button
              type="button"
              onClick={() => setTradesExpanded((expanded) => !expanded)}
              aria-expanded={tradesExpanded}
              className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink-2 transition hover:bg-surface-alt"
            >
              Trades {formatNum(tradeCount, 0)}
              <svg width="12" height="12" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={tradesExpanded ? "M3.5 8.5 7 5l3.5 3.5" : "M3.5 5.5 7 9l3.5-3.5"} />
              </svg>
            </button>
          )}

          <div className="ml-auto flex shrink-0 items-center gap-2">
            {!isRunning && (
              <>
                <span className="text-[11px] font-medium text-ink-3">Replay</span>
                <input
                  type="date"
                  value={replayFrom}
                  onChange={(e) => setReplayFrom(e.target.value)}
                  className="w-[132px] rounded-md border border-line bg-surface-alt px-2 py-1.5 text-xs text-ink-1 focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <select
                  value={replaySpeed}
                  onChange={(e) => setReplaySpeed(e.target.value)}
                  className="rounded-md border border-line bg-surface-alt px-2 py-1.5 text-xs text-ink-1 focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  <option value="">1x</option>
                  <option value="10">10x</option>
                  <option value="60">60x</option>
                  <option value="300">300x</option>
                  <option value="600">600x</option>
                </select>
              </>
            )}
            {canReset && (
              <button
                type="button"
                onClick={handleReset}
                className="rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-xs font-semibold text-ink-2 hover:bg-surface-alt"
              >
                Reset
              </button>
            )}
            {canStop && (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex min-w-[86px] items-center justify-center gap-1.5 rounded-md border border-loss/40 bg-loss-bg px-3 py-2 text-xs font-bold text-loss hover:brightness-95"
              >
                <svg width="10" height="10" viewBox="0 0 11 11" fill="currentColor">
                  <rect x="1.5" y="1.5" width="8" height="8" rx="1" />
                </svg>
                Stop
              </button>
            )}
            {!isRunning && (
              <button
                type="button"
                onClick={handleStart}
                disabled={!canStart}
                className="inline-flex min-w-[112px] items-center justify-center gap-1.5 rounded-md bg-accent px-3 py-2 text-xs font-bold text-white shadow-[0_1px_4px_rgba(124,58,237,0.25)] transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <svg width="11" height="11" viewBox="0 0 11 11" fill="currentColor">
                  <polygon points="2,1 10,5.5 2,10" />
                </svg>
                {loading ? "Starting" : "Start Paper"}
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="border-t border-loss/30 bg-loss-bg px-4 py-2 text-xs text-loss">
            {error}
          </div>
        )}

        {session && status !== "idle" && paperMetrics && (
          <div className="grid grid-cols-4 gap-x-6 gap-y-2 border-t border-line px-4 py-2 sm:grid-cols-6 lg:grid-cols-10">
            <StatCard label="Return" value={formatPct(paperMetrics.totalReturnPct)} color={pnlColor(paperMetrics.totalReturnPct)} />
            <StatCard label="Net PnL" value={formatNum(paperMetrics.netPnl)} color={pnlColor(paperMetrics.netPnl)} />
            <StatCard label="Sharpe" value={session.metricsHistoryAvailable ? formatNum(paperMetrics.sharpe) : "—"} color={session.metricsHistoryAvailable ? pnlColor(paperMetrics.sharpe) : undefined} />
            <StatCard label="Sortino" value={session.metricsHistoryAvailable ? formatNum(paperMetrics.sortino) : "—"} color={session.metricsHistoryAvailable ? pnlColor(paperMetrics.sortino) : undefined} />
            <StatCard label="Calmar" value={session.metricsHistoryAvailable ? formatNum(paperMetrics.calmar) : "—"} color={session.metricsHistoryAvailable ? pnlColor(paperMetrics.calmar) : undefined} />
            <StatCard label="Max DD" value={session.metricsHistoryAvailable ? formatPct(paperMetrics.maxDrawdownPct) : "—"} color={session.metricsHistoryAvailable && paperMetrics.maxDrawdownPct > 0 ? "var(--red)" : undefined} />
            <StatCard label="Win Rate" value={formatPct(winRate != null ? winRate * 100 : undefined)} color={winRate == null ? undefined : pnlColor(winRate - 0.5)} />
            <StatCard label="Trades" value={formatNum(tradeCount, 0)} />
            <StatCard label="Benchmark" value={session.metricsHistoryAvailable ? formatPct(paperMetrics.benchmarkReturnPct) : "—"} color={session.metricsHistoryAvailable ? pnlColor(paperMetrics.benchmarkReturnPct) : undefined} />
            <StatCard
              label="Funding"
              value={
                paperMetrics.fundingCostPaid !== 0
                  ? `${paperMetrics.fundingCostPaid > 0 ? "-" : "+"}${formatNum(Math.abs(paperMetrics.fundingCostPaid))}`
                  : "—"
              }
              color={paperMetrics.fundingCostPaid === 0 ? undefined : pnlColor(-paperMetrics.fundingCostPaid)}
            />
          </div>
        )}

        {session && status !== "idle" && (
          <div className="grid grid-cols-3 gap-x-6 gap-y-2 border-t border-line px-4 py-2 sm:grid-cols-6">
            <StatCard label="Price" value={formatNum(session.lastPrice, 4)} />
            <StatCard label="Equity" value={formatNum(session.equity)} />
            <StatCard label="Realized" value={`${session.realizedPnl >= 0 ? "+" : ""}${formatNum(session.realizedPnl)}`} color={pnlColor(session.realizedPnl)} />
            <StatCard label="Unrealized" value={`${session.unrealizedPnl >= 0 ? "+" : ""}${formatNum(session.unrealizedPnl)}`} color={pnlColor(session.unrealizedPnl)} />
            <StatCard
              label="Position"
              value={session.position.side ? `${session.position.side.toUpperCase()} ${formatNum(session.position.qty, 4)}` : "Flat"}
              color={
                session.position.side === "long"
                  ? "var(--green)"
                  : session.position.side === "short"
                  ? "var(--red)"
                  : undefined
              }
            />
            <StatCard label="Entry" value={session.position.entryPrice != null ? formatNum(session.position.entryPrice, 4) : "—"} />
          </div>
        )}

        {trades.length > 0 && tradesExpanded && (
          <div className="border-t border-line">
            <div className="max-h-[220px] overflow-auto px-4 py-3">
              <div className="overflow-x-auto rounded-lg border border-line">
                <table className="w-full min-w-[550px] text-left text-xs">
                  <thead>
                    <tr className="border-b border-line bg-surface-alt text-[10px] uppercase text-ink-3">
                      <th className="px-3 py-2 font-semibold">Side</th>
                      <th className="px-3 py-2 font-semibold">Entry</th>
                      <th className="px-3 py-2 text-right font-semibold">Entry $</th>
                      <th className="px-3 py-2 font-semibold">Exit</th>
                      <th className="px-3 py-2 text-right font-semibold">Exit $</th>
                      <th className="px-3 py-2 text-right font-semibold">Qty</th>
                      <th className="px-3 py-2 text-right font-semibold">PnL</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trades.map((t) => {
                      const isLong = t.side === "long";
                      return (
                        <tr key={t.id} className="border-b border-line/60 transition-colors hover:bg-surface-alt">
                          <td className="px-3 py-1.5">
                            <span
                              className="inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold"
                              style={{
                                background: isLong ? "var(--green-bg)" : "var(--red-bg)",
                                color: isLong ? "var(--green)" : "var(--red)",
                              }}
                            >
                              {t.side}
                            </span>
                          </td>
                          <td className="px-3 py-1.5 font-mono text-[11px] text-ink-2">{formatTime(t.entryTime)}</td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums text-ink-1">{formatNum(t.entryPrice, 4)}</td>
                          <td className="px-3 py-1.5 font-mono text-[11px] text-ink-2">{formatTime(t.exitTime)}</td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums text-ink-1">{t.exitPrice != null ? formatNum(t.exitPrice, 4) : "—"}</td>
                          <td className="px-3 py-1.5 text-right font-mono tabular-nums text-ink-2">{formatNum(t.qty, 4)}</td>
                          <td className="px-3 py-1.5 text-right font-mono font-semibold tabular-nums" style={{ color: pnlColor(t.pnl) }}>
                            {t.pnl >= 0 ? "+" : ""}
                            {formatNum(t.pnl)}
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
      </div>
    </div>
  );
}
