"use client";

/**
 * usePaperSession — the paper-trading controller, lifted out of the old
 * PaperTradingPanel so the workspace can lay out its chart, trades, stats and
 * start/stop controls separately. Behaviour is unchanged.
 */

import { useState, useEffect, useRef, useCallback, useMemo } from "react";
import type { TradeFill } from "@/lib/backtest/trade-details";
import type {
  MultiPaneChartHandle,
  ChartMarker,
  BarItem,
  PaneSeriesConfig,
  IndicatorPaneConfig,
} from "@/components/strategy/MultiPaneChart";
import { tradeMarks } from "@/lib/chart/trade-annotations";
import type { IndicatorsResponse } from "@/app/api/strategies/[id]/indicators/route";
import { usePaperStream } from "@/components/strategy/usePaperStream";
import { isTimeframe, TIMEFRAME_MS } from "@/lib/market-data/types";

const POLL_SESSION_MS = 1000;
const POLL_TRADES_MS = 3000;

export type Position = {
  side: "long" | "short" | null;
  qty: number;
  entryPrice: number | null;
};

export type SessionSnapshot = {
  liquidatedAt?: string;
  account?: import("@/lib/strategy/account-rules").AccountSnapshot;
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

export type PaperTrade = {
  id: string;
  side: string;
  qty: number;
  entryTime: string;
  entryPrice: number;
  exitTime: string | null;
  exitPrice: number | null;
  pnl: number;
  /** Fills of a staged exit; exitPrice is their average once closed. */
  fills?: TradeFill[] | null;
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


export function usePaperSession({
  strategyId,
  strategyTimeframe = "1h",
  disableRun = false,
  onSessionBusyChange,
}: {
  strategyId: string;
  strategyTimeframe?: string;
  disableRun?: boolean;
  onSessionBusyChange?: (busy: boolean) => void;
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
  const [indicators, setIndicators] = useState<IndicatorsResponse | null>(null);
  const [activeIndicatorIds, setActiveIndicatorIds] = useState<Set<string>>(new Set());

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
            label: group.fields.length > 1 ? `${group.name} · ${field.label}` : group.name,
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
          title: group.name,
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
          color: isLong ? "#199670" : "#d75c75",
          text: isLong ? "Long" : "Short",
        });
      }
      // Exit markers — added separately so a trade first seen as open gets
      // them as its fills arrive. A staged exit has one per fill, and its
      // earlier fills show while the rest of the position is still open.
      // Labelled like the history chart: TP/SL/Exit, TP1/TP2 for staged targets.
      const marks = tradeMarks(t).filter((m) => m.role === "exit");
      for (const { time, short, color } of marks) {
        const key = `${t.id}@${time}`;
        if (seenExitIdsRef.current.has(key)) continue;
        seenExitIdsRef.current.add(key);
        changed = true;
        allMarkersRef.current.push({
          time: toUTCSec(time),
          position: isLong ? "aboveBar" : "belowBar",
          shape: isLong ? "arrowDown" : "arrowUp",
          color,
          text: short,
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

  return {
    session, trades, closedTrades, error, loading, restoring, status, isRunning,
    replayFrom, setReplayFrom, replaySpeed, setReplaySpeed,
    chartRef, chartTimeframe, chartBarsLoading, chartBarsUnavailable,
    setChartTimeframe: handleChartTimeframeChange,
    indicators, activeIndicatorIds, toggleIndicator, priceOverlays, indicatorPanes,
    showChart, paperMetrics, tradeCount, winRate, latestBar,
    canStart, canStop, canReset,
    start: handleStart, stop: handleStop, reset: handleReset,
  };
}

export type PaperController = ReturnType<typeof usePaperSession>;
