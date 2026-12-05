"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  MultiPaneChart,
  type BarItem,
  type ChartTrade,
} from "@/components/strategy/MultiPaneChart";
import type { IndicatorsResponse } from "@/app/api/strategies/[id]/indicators/route";
import { deriveChartProps } from "./useBacktestRun";
import { isTimeframe, TIMEFRAME_MS } from "@/lib/market-data/types";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { tradeAt } from "@/lib/chart/trade-annotations";
import type { ChartType, DisplayIndicator } from "@/lib/chart/display-indicators";

/** How the chart is drawn: per-browser preferences shared by every strategy. */
export type ChartView = {
  chartType: ChartType;
  displayIndicators: DisplayIndicator[];
  showTradeLevels: boolean;
  onRemoveDisplay: (key: string) => void;
};

export type TradeLocation = {
  time: string;
  price: number | null;
  side: string;
  label: string;
  market?: {
    instrument: string;
    venueSymbol: string;
    timeframe: string;
    account: { venue: string; network: string };
  };
};

/** Display span presets for the market chart. */
export type RangePreset = "1D" | "1W" | "1M" | "3M" | "6M" | "1Y" | "ALL" | "RUN";
export type RangeRequest = { preset: RangePreset; key: number };

export const RANGE_SPAN_MS: Record<Exclude<RangePreset, "ALL" | "RUN">, number> = {
  "1D": 86_400_000,
  "1W": 7 * 86_400_000,
  "1M": 30 * 86_400_000,
  "3M": 91 * 86_400_000,
  "6M": 182 * 86_400_000,
  "1Y": 365 * 86_400_000,
};
/** Earliest time requested for "All": before any stored perpetual series. */
export const ALL_HISTORY_START_MS = Date.UTC(2017, 0, 1);
/** Most candles one range preset loads; coarser intervals are chosen above it. */
export const MAX_RANGE_BARS = 4_000;

type Chunk = { bars: BarItem[]; indicators?: IndicatorsResponse | null };
/** One request; the bars API caps a page at 2,000 candles. */
const SIZE = 2000;

export function HistoryChart({
  strategyId,
  tf,
  start,
  end,
  runStart,
  runEnd,
  location,
  trades,
  active,
  seed,
  rangeRequest,
  onLastBar,
  onHoverBar,
  onLoadingChange,
  onUserViewport,
  view,
}: {
  strategyId: string;
  tf: string;
  /** Loading bounds (ISO). Omitted bounds load all stored history up to now. */
  start?: string | null;
  end?: string | null;
  /** Backtest window (ISO, inclusive); candles outside it are greyed out. */
  runStart?: string | null;
  runEnd?: string | null;
  location?: TradeLocation | null;
  trades: ChartTrade[];
  active: Set<string>;
  seed?: Chunk;
  rangeRequest?: RangeRequest | null;
  onHoverBar?: (bar?: BarItem) => void;
  onLastBar?: (bar: BarItem | undefined) => void;
  onLoadingChange?: (loading: boolean) => void;
  /** Called when the user pans or zooms (a chosen range no longer applies). */
  onUserViewport?: () => void;
  view?: ChartView;
}) {
  const tr = useUITranslation();
  const step = (isTimeframe(tf) ? TIMEFRAME_MS[tf] : 3600000) / 1000;
  const floor = (n: number) => Math.floor(n / step) * step;
  const lower = floor((start ? Date.parse(start) : ALL_HISTORY_START_MS) / 1000);
  const upper = floor(end ? Date.parse(end) / 1000 : Date.now() / 1000);
  const focus = location ? floor(Date.parse(location.time) / 1000) : undefined;
  const [chunks, setChunks] = useState<Chunk[]>([]);
  const pendingRange = useRef<[number, number] | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const bounds = useRef<{ first: number; last: number } | null>(null);
  // Set once a request past an edge comes back empty: there is no more
  // stored history that way, so scrolling stops asking for it.
  const exhausted = useRef({ before: false, after: false });
  const controller = useRef<AbortController | null>(null);
  const [visibleRange, setVisibleRange] = useState<{ from: number; to: number; key: number } | null>(null);
  const initial = seed && !location ? seed : undefined;
  const data = useMemo(
    () =>
      [...chunks, ...(initial ? [initial] : [])]
        .filter((c) => c.bars.length > 0)
        .sort((a, b) => (a.bars[0]?.time ?? 0) - (b.bars[0]?.time ?? 0)),
    [chunks, initial],
  );
  const bars = useMemo(() => {
    // Chunks can overlap by a candle at their seams; keep one bar per time.
    const out: BarItem[] = [];
    for (const c of data) for (const b of c.bars) {
      const last = out[out.length - 1];
      if (!last || b.time > last.time) out.push(b);
    }
    return out;
  }, [data]);
  const series = useMemo(() => {
    const sets = data.map((c) => deriveChartProps(c.indicators ?? null, active));
    const last = sets.find((s) => s.priceOverlays.length || s.indicatorPanes.length);
    const merge = (points: Array<{ time: number; value: number }>) => {
      const out: Array<{ time: number; value: number }> = [];
      for (const p of points) if (!out.length || p.time > out[out.length - 1].time) out.push(p);
      return out;
    };
    return {
      priceOverlays: (last?.priceOverlays ?? []).map((o) => ({
        ...o,
        data: merge(sets.flatMap(
          (s) => s.priceOverlays.find((x) => x.seriesId === o.seriesId)?.data ?? [],
        )),
      })),
      indicatorPanes: (last?.indicatorPanes ?? []).map((p) => ({
        ...p,
        series: p.series.map((o) => ({
          ...o,
          data: merge(sets.flatMap(
            (s) =>
              s.indicatorPanes
                .find((x) => x.paneId === p.paneId)
                ?.series.find((x) => x.seriesId === o.seriesId)?.data ?? [],
          )),
        })),
      })),
    };
  }, [data, active]);

  const activeRange = useMemo(() => {
    if (!runStart || !runEnd) return null;
    const from = floor(Date.parse(runStart) / 1000);
    const to = Date.parse(runEnd) / 1000;
    return Number.isFinite(from + to) ? { from, to } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [runStart, runEnd, step]);

  const fetchChunk = async (first: number, last: number, signal: AbortSignal): Promise<Chunk> => {
    const from = new Date(first * 1000).toISOString(),
      to = new Date((last + step) * 1000).toISOString();
    const read = async (url: string) => {
      const res = await fetch(url, { signal });
      if (!res.ok) throw Error(String(res.status));
      return res.json();
    };
    const market = location?.market;
    if (market) {
      const q = new URLSearchParams({
        exchange: market.account.venue,
        symbol:
          market.account.venue === "hyperliquid"
            ? market.venueSymbol.replace("/USDC:USDC", "/USDT:USDT")
            : market.venueSymbol,
        timeframe: tf,
        from,
        to,
        limit: String(SIZE),
      });
      const res = await read("/api/market-data/candles?" + q);
      return {
        bars: res.candles.map((c: BarItem & { openTime: string }) => ({
          ...c,
          time: Date.parse(c.openTime) / 1000,
        })),
      };
    }
    const q = new URLSearchParams({ timeframe: tf, start: from, end: to, limit: String(SIZE) });
    const path = "/api/strategies/" + strategyId;
    const [barsRes, indicators] = await Promise.all([
      read(path + "/bars?" + q),
      read(path + "/indicators?" + q).catch(() => null),
    ]);
    return { bars: barsRes, indicators };
  };

  /** Load [first, last] (candle open times, UTC seconds) in parallel pages. */
  const loadWindows = async (windows: Array<[number, number]>) => {
    const wanted = windows.filter(([a, b]) => a <= b);
    if (controller.current || wanted.length === 0) return;
    const abort = new AbortController();
    controller.current = abort;
    pendingRange.current = [Math.min(...wanted.map((w) => w[0])), Math.max(...wanted.map((w) => w[1]))];
    setBusy(true);
    setError(false);
    try {
      const pages: Array<[number, number]> = [];
      for (const [a, b] of wanted) {
        for (let p = b; p >= a; p -= SIZE * step) pages.push([Math.max(a, p - (SIZE - 1) * step), p]);
      }
      const loaded = await Promise.all(pages.map(([a, b]) => fetchChunk(a, b, abort.signal)));
      if (abort.signal.aborted) return;
      const prev = bounds.current;
      const side = (test: (p: [number, number]) => boolean) => {
        const got = pages.flatMap((p, i) => (test(p) ? [loaded[i].bars.length] : []));
        return got.length > 0 && got.every((n) => n === 0);
      };
      if (prev && side(([, b]) => b < prev.first)) exhausted.current.before = true;
      if (prev && side(([a]) => a > prev.last)) exhausted.current.after = true;
      const first = Math.min(...pages.map((p) => p[0]), prev?.first ?? Infinity);
      const last = Math.max(...pages.map((p) => p[1]), prev?.last ?? -Infinity);
      bounds.current = { first, last };
      if (first <= lower) exhausted.current.before = true;
      if (last >= upper) exhausted.current.after = true;
      pendingRange.current = null;
      setChunks((c) => [...c, ...loaded.filter((x) => x.bars.length > 0)]);
    } catch {
      if (!abort.signal.aborted) setError(true);
    } finally {
      if (!abort.signal.aborted) {
        controller.current = null;
        setBusy(false);
      }
    }
  };

  const load = (first: number, last: number) => loadWindows([[first, last]]);

  /** Make sure [from, to] is loaded, extending the loaded block on either side. */
  const ensure = (from: number, to: number) => {
    const b = bounds.current;
    if (!b) return loadWindows([[Math.max(lower, from), Math.min(upper, to)]]);
    return loadWindows([
      [Math.max(lower, from), Math.min(b.first - step, upper)],
      [Math.max(b.last + step, lower), Math.min(upper, to)],
    ]);
  };

  useEffect(() => {
    if (initial?.bars.length)
      bounds.current = {
        first: initial.bars[0].time,
        last: initial.bars[initial.bars.length - 1].time,
      };
    else {
      const last = Math.min(upper, (focus ?? upper) + 100 * step);
      void load(Math.max(lower, last - (SIZE - 1) * step), last);
    }
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
    // The parent keys this chart by market, run, interval and selected trade.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Range presets: load the span, then frame it.
  useEffect(() => {
    if (!rangeRequest) return;
    let cancelled = false;
    const run = async () => {
      // Wait for an in-flight page so the preset is not dropped.
      while (controller.current && !cancelled) await new Promise((r) => setTimeout(r, 60));
      if (cancelled) return;
      const preset = rangeRequest.preset;
      let from: number, to: number;
      if (preset === "RUN" && activeRange) {
        from = activeRange.from;
        to = floor(activeRange.to);
      } else if (preset === "ALL" || preset === "RUN") {
        from = lower;
        to = upper;
      } else {
        to = upper;
        from = Math.max(lower, floor(to - RANGE_SPAN_MS[preset] / 1000));
      }
      await ensure(from, to);
      if (cancelled) return;
      const loadedFirst = bounds.current?.first ?? from;
      setVisibleRange({ from: Math.max(from, loadedFirst), to: to + step, key: rangeRequest.key });
    };
    void run();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeRequest?.key]);

  useEffect(() => {
    onLastBar?.(bars.at(-1));
  }, [bars, onLastBar]);
  useEffect(() => {
    onLoadingChange?.(busy);
  }, [busy, onLoadingChange]);
  const atEdge = (from: number, to: number) => {
    onUserViewport?.();
    const b = bounds.current;
    if (!b || controller.current || error) return;
    if (from <= b.first + step * 30 && b.first > lower && !exhausted.current.before)
      void load(Math.max(lower, b.first - SIZE * step), b.first - step);
    else if (to >= b.last - step * 30 && b.last < upper && !exhausted.current.after)
      void load(b.last + step, Math.min(upper, b.last + SIZE * step));
  };
  // A label-less location is only a viewport anchor (paper history, range presets), not a trade.
  // The trade a located entry or exit belongs to: labelled in full, with its levels.
  const selectedTrade = useMemo(
    () => (location?.label ? (tradeAt(trades, location.time, location.label) as ChartTrade | undefined) ?? null : null),
    [trades, location],
  );
  const missing = focus != null && !!location?.label && !bars.some((b) => b.time === focus);
  // The visible window starts where the data does: frame the first bars when
  // "All" reaches back to the start of the stored series.
  const shownRange = visibleRange && bars.length
    ? { ...visibleRange, from: Math.max(visibleRange.from, bars[0].time) }
    : visibleRange;
  return (
    <>
      {bars.length > 0 && (
        <MultiPaneChart
          fitHeight
          hideEquity
          mode="backtest"
          bars={bars}
          intervalSeconds={step}
          focusTime={focus}
          selectedLabel={location ? tr(location.label) : undefined}
          onViewport={atEdge}
          onHoverBar={onHoverBar}
          equity={undefined}
          trades={trades}
          activeRange={activeRange}
          visibleRange={shownRange}
          selectedTrade={selectedTrade}
          chartType={view?.chartType}
          displayIndicators={view?.displayIndicators}
          showTradeLevels={view?.showTradeLevels}
          onRemoveDisplay={view?.onRemoveDisplay}
          {...series}
        />
      )}
      {(busy || error || (!busy && (!bars.length || missing))) && (
        <div
          role="status"
          className="absolute bottom-8 left-3 z-10 rounded bg-surface px-2 py-1 text-xs text-ink-2"
        >
          {tr(
            error
              ? "Unable to load candles"
              : busy
                ? "Loading candles…"
                : "No stored candle at this time",
          )}
          {error && (
            <button
              className="ml-2 underline"
              onClick={() => {
                if (pendingRange.current) void load(...pendingRange.current);
              }}
            >
              {tr("Retry")}
            </button>
          )}
        </div>
      )}
    </>
  );
}
