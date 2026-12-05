"use client";

import { IndicatorLegend } from "./IndicatorLegend";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import { isTradeDetails } from "@/lib/backtest/trade-details";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useImperativeHandle,
  forwardRef,
  type Ref,
} from "react";
import {
  createChart,
  createSeriesMarkers,
  ColorType,
  CandlestickSeries,
  LineSeries,
  HistogramSeries,
  type IChartApi,
  type ISeriesApi,
  type ISeriesMarkersPluginApi,
  type SeriesMarker,
  type Time,
  type IRange,
  type SeriesType,
  type MouseEventParams,
} from "lightweight-charts";

// ── Public types ─────────────────────────────────────────────

export type BarItem = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

export type EquityPoint = { time: number; value: number };
export type PricePoint = { time: number; value: number };

export type ChartTrade = {
  id?: string;
  side: "long" | "short";
  entryTime: string;
  exitTime: string | null;
  entryPrice: number;
  exitPrice: number | null;
  qty?: number;
  pnl?: number;
  /** Backtest trade detail; a staged exit carries one fill per target. */
  details?: unknown;
  /** Paper trade fills of a staged exit. */
  fills?: Array<{ time: string; pnl: number }> | null;
};

export type ChartMarker = {
  time: number;
  position: "aboveBar" | "belowBar";
  shape: "arrowUp" | "arrowDown";
  text?: string;
  color?: string;
};

/** Config for a single named series within a pane. */
export type PaneSeriesConfig = {
  seriesId: string;
  label: string;
  type: "line" | "histogram";
  color: string;
  data?: { time: number; value: number }[];
};

/** Config for a complete indicator sub-pane (separate from price). */
export type IndicatorPaneConfig = {
  paneId: string;
  /** Pane heading, e.g. "RSI (period 14)". */
  title?: string;
  /** Height relative to the price pane; default 0.6. */
  heightRatio?: number;
  series: PaneSeriesConfig[];
};

export type MultiPaneChartHandle = {
  appendEquity: (point: EquityPoint) => void;
  appendPrice: (point: PricePoint) => void;
  appendBar: (bar: BarItem) => void;
  initBars: (bars: BarItem[]) => void;
  replaceBars: (bars: BarItem[]) => void;
  setMarkers: (markers: ChartMarker[]) => void;
  reset: () => void;
  appendIndicatorPoint: (seriesId: string, point: { time: number; value: number }) => void;
  setIndicatorData: (seriesId: string, points: { time: number; value: number }[]) => void;
};

/** Backward-compat alias. */
export type TwoPaneChartHandle = MultiPaneChartHandle;

type MultiPaneChartProps = {
  heightTop?: number;
  heightBottom?: number;
  fitHeight?: boolean;
  bars?: BarItem[];
  intervalSeconds?: number;
  focusTime?: number;
  selectedLabel?: string;
  onHoverBar?: (bar?: BarItem) => void;
  onViewport?: (from: number, to: number) => void;
  equity?: EquityPoint[];
  trades?: ChartTrade[];
  mode: "backtest" | "paper";
  streaming?: boolean;
  priceOverlays?: PaneSeriesConfig[];
  indicatorPanes?: IndicatorPaneConfig[];
  /** Hide the equity sub-pane (the workspace shows equity in its Performance tab). */
  hideEquity?: boolean;
  /**
   * Bars inside this window (UTC seconds, inclusive) draw normally; bars
   * outside it are greyed out — used to set the backtest window apart from
   * the surrounding market history.
   */
  activeRange?: { from: number; to: number } | null;
  /** Request a visible time window (UTC seconds). A new key re-applies it. */
  visibleRange?: { from: number; to: number; key: number } | null;
};

const INACTIVE_BAR = "rgba(140,150,150,0.5)";

// ── Shared chart options ─────────────────────────────────────

function chartTheme() {
  return {
    layout: {
      background: { type: ColorType.Solid as const, color: "#ffffff" },
      textColor: "#2f3837",
      fontSize: 12,
      fontFamily: "Inter, system-ui, sans-serif",
    },
    grid: {
      vertLines: { color: "rgba(255,255,255,0)" },
      horzLines: { color: "#eef2f2", style: 0 },
    },
    crosshair: {
      vertLine: {
        color: "#a8b0b0",
        labelBackgroundColor: "#2f3837",
      },
      horzLine: {
        color: "#a8b0b0",
        labelBackgroundColor: "#2f3837",
      },
    },
    border: "#e9eeee",
    up: "#199670",
    down: "#d75c75",
    equity: "#22a293",
    separator: "#e9eeee",
  };
}

function isoToSec(iso: string): number | null {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return null;
  return Math.floor(ts / 1000);
}

export function buildMarkers(trades: ChartTrade[], bars: BarItem[], intervalSeconds?: number): SeriesMarker<Time>[] {
  const markers: SeriesMarker<Time>[] = [];
  const times = bars.map(bar => bar.time).sort((a, b) => a - b);
  // A fill belongs to the candle whose interval contains it. Searching the
  // loaded candles (rather than requiring an exact open-time match) keeps
  // markers on every interval, including resampled series with gaps and
  // candles whose open is not a multiple of the interval (e.g. weekly).
  const candleTime = (iso: string) => {
    const seconds = isoToSec(iso);
    if (seconds == null) return null;
    if (!intervalSeconds) return seconds;
    let lo = 0, hi = times.length - 1, found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= seconds) { found = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return found >= 0 && seconds < times[found] + intervalSeconds ? times[found] : null;
  };
  for (const t of trades) {
    const entryTs = candleTime(t.entryTime);
    if (entryTs != null) {
      const isLong = t.side === "long";
      markers.push({
        time: entryTs as Time,
        position: "belowBar" as const,
        color: isLong ? "#199670" : "#d75c75",
        shape: "arrowUp" as const,
      });
    }
    // A staged exit gets a marker at each fill; other trades at their exit.
    const staged = (isTradeDetails(t.details) ? t.details.fills : t.fills) ?? [];
    const fills = staged.length ? staged : t.exitTime ? [{ time: t.exitTime, pnl: t.pnl }] : [];
    for (const fill of fills) {
      const exitTs = candleTime(fill.time);
      if (exitTs != null) {
        markers.push({
          time: exitTs as Time,
          position: "aboveBar" as const,
          color: fill.pnl == null ? "#697270" : fill.pnl >= 0 ? "#199670" : "#d75c75",
          shape: "arrowDown" as const,
        });
      }
    }
  }
  markers.sort((a, b) => (a.time as number) - (b.time as number));
  return markers;
}

// ── Component ────────────────────────────────────────────────

const DEFAULT_TOP = 320;
const DEFAULT_BOTTOM = 180;
const INDICATOR_PANE_FIXED_HEIGHT = 120;
const INDICATOR_PANE_MIN_HEIGHT = 80;

function computeHeights(
  totalHeight: number,
  requestedTop: number,
  requestedBottom: number,
  fitHeight: boolean,
  indicatorCount: number,
  indicatorRatios: number[],
  hideEquity = false,
): { top: number; indicators: number[]; bottom: number } {
  if (!fitHeight || totalHeight <= 1) {
    const indicators = indicatorRatios.map(() => INDICATOR_PANE_FIXED_HEIGHT);
    return { top: requestedTop, indicators, bottom: requestedBottom };
  }

  const bottom = hideEquity
    ? 0
    : Math.min(
        Math.max(requestedBottom, 112),
        Math.max(112, Math.round(totalHeight * 0.28)),
      );
  const remainingForPriceAndIndicators = Math.max(180, totalHeight - bottom - (hideEquity ? 0 : 1) - indicatorCount);
  // indicators take a fraction of the price pane height
  // price: remainingForPriceAndIndicators / (1 + sum of ratios)
  const ratioSum = indicatorRatios.reduce((s, r) => s + (r ?? 0.6), 0);
  const top = Math.max(
    180,
    Math.round(remainingForPriceAndIndicators / (1 + ratioSum)),
  );
  const indicators = indicatorRatios.map((r) =>
    Math.max(INDICATOR_PANE_MIN_HEIGHT, Math.round(top * (r ?? 0.6))),
  );
  return { top, indicators, bottom };
}

export const MultiPaneChart = forwardRef(function MultiPaneChart(
  {
    heightTop = DEFAULT_TOP,
    heightBottom = DEFAULT_BOTTOM,
    fitHeight = false,
    bars,
    intervalSeconds, focusTime, selectedLabel, onViewport, onHoverBar,
    equity,
    trades,
    mode,
    streaming = false,
    priceOverlays = [],
    indicatorPanes = [],
    hideEquity = false,
    activeRange,
    visibleRange,
  }: MultiPaneChartProps,
  ref: Ref<MultiPaneChartHandle>,
) {
  const { lang } = useLang();
  const tr = useUITranslation();
  const viewport = useRef<IRange<Time> | null>(null);
  const hover = useRef(onHoverBar);
  hover.current = onHoverBar;
  const reportViewport = useRef(onViewport);
  reportViewport.current = onViewport;
  const wrapperRef = useRef<HTMLDivElement>(null);
  const topContainerRef = useRef<HTMLDivElement>(null);
  const bottomContainerRef = useRef<HTMLDivElement>(null);
  // One container div ref per indicator pane (created dynamically via array)
  const indicatorContainerRefs = useRef<(HTMLDivElement | null)[]>([]);

  // Chart instances: [price, ...indicators, equity]
  const chartsRef = useRef<IChartApi[]>([]);
  // Stacked panes are separate charts; give every right price scale the widest
  // one's width so the plots, bars and time axes line up vertically.
  const alignFrameRef = useRef(0);
  const alignPriceScales = useCallback(() => {
    cancelAnimationFrame(alignFrameRef.current);
    alignFrameRef.current = requestAnimationFrame(() => {
      const charts = chartsRef.current;
      let widest = 0;
      for (const c of charts) {
        try { widest = Math.max(widest, c.priceScale("right").width()); } catch { /* disposed */ }
      }
      if (!widest) return;
      for (const c of charts) {
        try {
          if (c.priceScale("right").width() !== widest) c.applyOptions({ rightPriceScale: { minimumWidth: widest } });
        } catch { /* disposed */ }
      }
    });
  }, []);

  // Named series refs for the primary price/equity series
  const candlestickRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const priceLineRef = useRef<ISeriesApi<"Line"> | null>(null);
  const equitySeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);

  // Named series map for overlay + indicator series: seriesId → ISeriesApi
  const seriesMapRef = useRef<Map<string, ISeriesApi<SeriesType>>>(new Map());

  // Sync guard to prevent infinite loop
  const isSyncingRef = useRef(false);
  // Hovered value per indicator series, shown in each pane's legend.
  const [hoverValues, setHoverValues] = useState<Record<string, number>>({});
  const appliedRangeKey = useRef<number | null>(null);

  // ── Create charts ────────────────────────────────────────
  useEffect(() => {
    const topEl = topContainerRef.current;
    const bottomEl = bottomContainerRef.current;
    if (!topEl || !bottomEl) return;

    const width = topEl.clientWidth;
    const theme = chartTheme();
    const ratios = indicatorPanes.map((p) => p.heightRatio ?? 0.6);
    const initialHeights = computeHeights(
      wrapperRef.current?.clientHeight ?? 0,
      heightTop,
      hideEquity ? 0 : heightBottom,
      fitHeight,
      indicatorPanes.length,
      ratios,
      hideEquity,
    );

    const allCharts: IChartApi[] = [];
    seriesMapRef.current.clear();

    // ─ Top chart (price) ─────────────────────────────────
    const topChart = createChart(topEl, {
      localization: { locale: lang },
      layout: theme.layout,
      grid: theme.grid,
      crosshair: { mode: 1, ...theme.crosshair },
      rightPriceScale: { borderColor: theme.border },
      timeScale: {
        borderColor: theme.border,
        timeVisible: true,
        secondsVisible: mode === "paper",
          minBarSpacing: 0.05,
      },
      width,
      height: initialHeights.top,
    });
    allCharts.push(topChart);

    const useCandlestick = (bars != null && bars.length > 0) || streaming;

    if (useCandlestick) {
      const cs = topChart.addSeries(CandlestickSeries, {
        upColor: theme.up,
        downColor: theme.down,
        borderVisible: true,
        wickUpColor: theme.up,
        wickDownColor: theme.down,
      });
      candlestickRef.current = cs;

      if (bars && bars.length > 0) {
        const sorted = [...bars].sort((a, b) => a.time - b.time);
        cs.setData(
          sorted.map((b) => {
            const outside = activeRange && (b.time < activeRange.from || b.time > activeRange.to);
            return {
              time: b.time as Time,
              open: b.open,
              high: b.high,
              low: b.low,
              close: b.close,
              ...(outside && { color: INACTIVE_BAR, wickColor: INACTIVE_BAR, borderColor: INACTIVE_BAR }),
            };
          }),
        );
      }

      const markers = buildMarkers(trades ?? [], bars ?? [], intervalSeconds);
      if (selectedLabel && bars?.some(b => b.time === focusTime)) {
        markers.push({time: focusTime as Time, position: "aboveBar", shape: "circle", color: "#007f75", text: selectedLabel});
        markers.sort((a,b) => Number(a.time) - Number(b.time));
      }
      markersPluginRef.current = createSeriesMarkers(cs, markers);
    } else {
      const ls = topChart.addSeries(LineSeries, {
        color: "#199670",
        lineWidth: 2,
        priceFormat: { type: "price", precision: 4, minMove: 0.0001 },
      });
      priceLineRef.current = ls;
      markersPluginRef.current = createSeriesMarkers(ls, []);
    }

    // Add overlay series to the price chart
    for (const overlay of priceOverlays) {
      const s = topChart.addSeries(LineSeries, {
        color: overlay.color,
        priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
        autoscaleInfoProvider: () => null,
        lineWidth: 1,
        priceFormat: { type: "price", precision: 4, minMove: 0.0001 },
      });
      if (overlay.data && overlay.data.length > 0) {
        s.setData(overlay.data.map((p) => ({ time: p.time as Time, value: p.value })));
      }
      seriesMapRef.current.set(overlay.seriesId, s as unknown as ISeriesApi<SeriesType>);
    }

    // ─ Indicator panes ───────────────────────────────────
    const indicatorCharts: IChartApi[] = [];
    for (let pi = 0; pi < indicatorPanes.length; pi++) {
      const pane = indicatorPanes[pi];
      const el = indicatorContainerRefs.current[pi];
      if (!el) continue;

      const indChart = createChart(el, {
        localization: { locale: lang },
        layout: theme.layout,
        grid: theme.grid,
        crosshair: { mode: 1, ...theme.crosshair },
        rightPriceScale: { borderColor: theme.border },
        timeScale: {
          borderColor: theme.border,
          timeVisible: true,
          secondsVisible: mode === "paper",
          minBarSpacing: 0.05,
        },
        width,
        height: initialHeights.indicators[pi] ?? INDICATOR_PANE_FIXED_HEIGHT,
      });
      indicatorCharts.push(indChart);
      allCharts.push(indChart);

      for (const s of pane.series) {
        const series =
          s.type === "histogram"
            ? indChart.addSeries(HistogramSeries, { color: s.color })
            : indChart.addSeries(LineSeries, {
                color: s.color,
                lineWidth: 1,
                priceFormat: { type: "price", precision: 4, minMove: 0.0001 },
              });
        if (s.data && s.data.length > 0) {
          series.setData(s.data.map((p) => ({ time: p.time as Time, value: p.value })));
        }
        seriesMapRef.current.set(s.seriesId, series as unknown as ISeriesApi<SeriesType>);
      }
    }

    // ─ Bottom chart (equity) ─────────────────────────────
    const bottomChart = createChart(bottomEl, {
      localization: { locale: lang },
      layout: theme.layout,
      grid: theme.grid,
      crosshair: { mode: 1, ...theme.crosshair },
      rightPriceScale: { borderColor: theme.border },
      timeScale: {
        borderColor: theme.border,
        timeVisible: true,
        secondsVisible: mode === "paper",
          minBarSpacing: 0.05,
      },
      width,
      height: Math.max(1, initialHeights.bottom),
    });
    allCharts.push(bottomChart);

    const eqSeries = bottomChart.addSeries(LineSeries, {
      color: theme.equity,
      lineWidth: 2,
      priceFormat: { type: "price", precision: 2, minMove: 0.01 },
    });
    equitySeriesRef.current = eqSeries;

    if (equity && equity.length > 0) {
      const sorted = [...equity].sort((a, b) => a.time - b.time);
      eqSeries.setData(sorted.map((p) => ({ time: p.time as Time, value: p.value })));
    }

    chartsRef.current = allCharts;

    const count = Math.max(35, Math.min(150, Math.floor(width / 8)));
    const center = focusTime == null ? -1 : bars?.findIndex(b => b.time >= focusTime) ?? -1;
    if (visibleRange && appliedRangeKey.current !== visibleRange.key && bars?.length) {
      // An explicit range request (range preset) wins over the remembered viewport.
      appliedRangeKey.current = visibleRange.key;
      viewport.current = { from: visibleRange.from as Time, to: visibleRange.to as Time };
    }
    for (const c of allCharts) {
      if (viewport.current && bars?.length && (c === topChart || c.timeScale().getVisibleRange())) c.timeScale().setVisibleRange(viewport.current);
      else {
        const end = center >= 0 ? center + Math.floor(count / 2) : (bars?.length ?? 0) + 4;
        c.timeScale().setVisibleLogicalRange({from: end - count, to: end});
      }
    }
    let interactingUntil = 0;
    const noticeGesture = () => { interactingUntil = performance.now() + 350; };
    const noticeDrag = (event: PointerEvent) => { if (event.buttons) noticeGesture(); };
    topEl.addEventListener("wheel", noticeGesture, {capture:true, passive:true});
    topEl.addEventListener("pointermove", noticeDrag, true);
    topEl.addEventListener("touchmove", noticeGesture, {capture:true, passive:true});
    const observe = (r: IRange<Time> | null) => {
      if (r && performance.now() <= interactingUntil) {
        viewport.current = r;
        reportViewport.current?.(Number(r.from), Number(r.to));
      }
    };
    topChart.timeScale().subscribeVisibleTimeRangeChange(observe);
    // Price labels change width as the visible range moves.
    topChart.timeScale().subscribeVisibleTimeRangeChange(alignPriceScales);
    alignPriceScales();

    // ── TimeScale sync (N charts) ──────────────────────────
    // Each chart's time-range change propagates to every other chart.
    const rangeHandlers: Array<[IChartApi, (range: IRange<Time> | null) => void]> = [];

    for (const srcChart of allCharts) {
      const handler = (range: IRange<Time> | null) => {
        if (
          isSyncingRef.current ||
          !range ||
          range.from == null ||
          range.to == null
        ) return;
        isSyncingRef.current = true;
        try {
          for (const dstChart of allCharts) {
            if (dstChart === srcChart) continue;
            if (dstChart.timeScale().getVisibleRange() == null) continue;
            try { dstChart.timeScale().setVisibleRange(range); } catch { /* empty */ }
          }
        } finally {
          isSyncingRef.current = false;
        }
      };
      srcChart.timeScale().subscribeVisibleTimeRangeChange(handler);
      rangeHandlers.push([srcChart, handler]);
    }

    // ── Crosshair sync (N charts) ──────────────────────────
    // When the user moves the crosshair on any chart, mirror it onto all others.
    // Each chart needs a "representative" series to pass to setCrosshairPosition.
    const primarySeriesMap = new Map<IChartApi, ISeriesApi<SeriesType>>();
    const priceTopSeries = candlestickRef.current ?? priceLineRef.current;
    if (priceTopSeries) primarySeriesMap.set(topChart, priceTopSeries as unknown as ISeriesApi<SeriesType>);
    for (let pi = 0; pi < indicatorPanes.length; pi++) {
      const pane = indicatorPanes[pi];
      const indChart = indicatorCharts[pi];
      if (!indChart || pane.series.length === 0) continue;
      const firstSeriesId = pane.series[0].seriesId;
      const firstSeries = seriesMapRef.current.get(firstSeriesId);
      if (firstSeries) primarySeriesMap.set(indChart, firstSeries);
    }
    primarySeriesMap.set(bottomChart, eqSeries as unknown as ISeriesApi<SeriesType>);

    for (const srcChart of allCharts) {
      const handler = (param: MouseEventParams<Time>) => {
        if (isSyncingRef.current) return;
        if (srcChart === topChart && priceTopSeries) {
          const point = param.seriesData.get(priceTopSeries);
          hover.current?.(point && "open" in point ? {...point, time:Number(point.time)} : undefined);
        }
        if (indicatorPanes.length) {
          const values: Record<string, number> = {};
          if (param.time != null) {
            for (const pane of indicatorPanes) for (const cfg of pane.series) {
              const value = cfg.data?.find((p) => p.time === Number(param.time))?.value;
              if (value != null) values[cfg.seriesId] = value;
            }
          }
          setHoverValues(values);
        }
        isSyncingRef.current = true;
        try {
          if (param.time) {
            for (const dstChart of allCharts) {
              if (dstChart === srcChart) continue;
              const dstSeries = primarySeriesMap.get(dstChart);
              if (!dstSeries) continue;
              try {
                dstChart.setCrosshairPosition(0, param.time, dstSeries);
              } catch { /* setCrosshairPosition throws on empty series */ }
            }
          } else {
            for (const dstChart of allCharts) {
              if (dstChart === srcChart) continue;
              try { dstChart.clearCrosshairPosition(); } catch { /* ignore */ }
            }
          }
        } finally {
          isSyncingRef.current = false;
        }
      };
      srcChart.subscribeCrosshairMove(handler);
    }

    // ── ResizeObserver ────────────────────────────────────
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = entry.contentRect.width;
        const nextHeights = computeHeights(
          entry.contentRect.height,
          heightTop,
          hideEquity ? 0 : heightBottom,
          fitHeight,
          indicatorPanes.length,
          ratios,
          hideEquity,
        );
        if (topEl) {
          topEl.style.height = `${nextHeights.top}px`;
          topChart.applyOptions({ width: w, height: nextHeights.top });
        }
        for (let pi = 0; pi < indicatorPanes.length; pi++) {
          const el = indicatorContainerRefs.current[pi];
          const ic = indicatorCharts[pi];
          const h = nextHeights.indicators[pi] ?? INDICATOR_PANE_FIXED_HEIGHT;
          if (el) el.style.height = `${h}px`;
          if (ic) ic.applyOptions({ width: w, height: h });
        }
        if (bottomEl && !hideEquity) {
          bottomEl.style.height = `${nextHeights.bottom}px`;
          bottomChart.applyOptions({ width: w, height: nextHeights.bottom });
        }
      }
    });
    if (wrapperRef.current) ro.observe(wrapperRef.current);

    // ── Cleanup ──────────────────────────────────────────
    return () => {
      topEl.removeEventListener("wheel", noticeGesture, true);
      topEl.removeEventListener("pointermove", noticeDrag, true);
      topEl.removeEventListener("touchmove", noticeGesture, true);
      topChart.timeScale().unsubscribeVisibleTimeRangeChange(observe);
      topChart.timeScale().unsubscribeVisibleTimeRangeChange(alignPriceScales);
      cancelAnimationFrame(alignFrameRef.current);
      ro.disconnect();
      for (const [c, h] of rangeHandlers) {
        try { c.timeScale().unsubscribeVisibleTimeRangeChange(h); } catch { /* ignore */ }
      }
      // crosshair handlers auto-disconnect on chart remove
      if (markersPluginRef.current) {
        markersPluginRef.current.detach();
        markersPluginRef.current = null;
      }
      for (const c of allCharts) {
        try { c.remove(); } catch { /* ignore */ }
      }
      chartsRef.current = [];
      candlestickRef.current = null;
      priceLineRef.current = null;
      equitySeriesRef.current = null;
      seriesMapRef.current.clear();
    };
    // For streaming mode, chart is long-lived (deps=[]).
    // For static mode, re-create when data or pane config changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, streaming ? [] : [lang, tr, bars, intervalSeconds, equity, trades, mode, heightTop, heightBottom, fitHeight, priceOverlays, indicatorPanes, hideEquity, activeRange?.from, activeRange?.to, visibleRange?.key]);

  // ── Streaming indicator series management ─────────────────
  //
  // In streaming mode the main effect runs once (deps=[]), capturing the
  // indicator props that existed at mount time (usually empty). This second
  // effect fires whenever priceOverlays / indicatorPanes change, and rebuilds
  // the overlay + indicator-pane series in the existing chart instances so live
  // appendIndicatorPoint() calls land on the right series.
  //
  // Note: we rely on the JSX render having already updated indicatorContainerRefs
  // (React processes ref callbacks before useEffect fires), so new container
  // divs are accessible by the time this effect runs.
  useEffect(() => {
    if (!streaming) return;
    const charts = chartsRef.current;
    if (charts.length < 2) return; // main effect hasn't initialised yet

    const topChart = charts[0];
    const equityChart = charts[charts.length - 1];
    if (!topChart || !equityChart || topChart === equityChart) return;

    const theme = chartTheme();

    // Remove all existing overlay series from the price chart.
    for (const s of seriesMapRef.current.values()) {
      try { topChart.removeSeries(s); } catch { /* already removed */ }
    }
    seriesMapRef.current.clear();

    // Remove old indicator charts (everything between price and equity).
    const oldIndicatorCharts = charts.slice(1, charts.length - 1);
    for (const ic of oldIndicatorCharts) {
      try { ic.remove(); } catch { /* already removed */ }
    }

    // Re-add overlay series to the price chart.
    for (const overlay of priceOverlays) {
      const s = topChart.addSeries(LineSeries, {
        color: overlay.color,
        priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
        autoscaleInfoProvider: () => null,
        lineWidth: 1,
        priceFormat: { type: "price", precision: 4, minMove: 0.0001 },
      });
      if (overlay.data && overlay.data.length > 0) {
        s.setData(overlay.data.map((p) => ({ time: p.time as Time, value: p.value })));
      }
      seriesMapRef.current.set(overlay.seriesId, s as unknown as ISeriesApi<SeriesType>);
    }

    // Create new indicator-pane charts.
    const newIndicatorCharts: IChartApi[] = [];
    const visibleRange = topChart.timeScale().getVisibleRange();

    for (let pi = 0; pi < indicatorPanes.length; pi++) {
      const pane = indicatorPanes[pi];
      const el = indicatorContainerRefs.current[pi];
      if (!el) continue;

      const indChart = createChart(el, {
        localization: { locale: lang },
        layout: theme.layout,
        grid: theme.grid,
        crosshair: { mode: 1, ...theme.crosshair },
        rightPriceScale: { borderColor: theme.border },
        timeScale: {
          borderColor: theme.border,
          timeVisible: true,
          secondsVisible: mode === "paper",
          minBarSpacing: 0.05,
        },
        width: el.clientWidth || 800,
        height: INDICATOR_PANE_FIXED_HEIGHT,
      });

      if (visibleRange) {
        try { indChart.timeScale().setVisibleRange(visibleRange); } catch { /* empty series */ }
      }

      for (const s of pane.series) {
        const series =
          s.type === "histogram"
            ? indChart.addSeries(HistogramSeries, { color: s.color })
            : indChart.addSeries(LineSeries, {
                color: s.color,
                lineWidth: 1,
                priceFormat: { type: "price", precision: 4, minMove: 0.0001 },
              });
        if (s.data && s.data.length > 0) {
          series.setData(s.data.map((p) => ({ time: p.time as Time, value: p.value })));
        }
        seriesMapRef.current.set(s.seriesId, series as unknown as ISeriesApi<SeriesType>);
      }
      newIndicatorCharts.push(indChart);
    }

    // Update chartsRef to reflect the new layout.
    chartsRef.current = [topChart, ...newIndicatorCharts, equityChart];
    alignPriceScales();

    // Add timescale sync between new indicator charts and existing charts.
    const allUpdated = chartsRef.current;
    for (const srcChart of newIndicatorCharts) {
      const handler = (range: IRange<Time> | null) => {
        if (isSyncingRef.current || !range || range.from == null || range.to == null) return;
        isSyncingRef.current = true;
        try {
          for (const dst of allUpdated) {
            if (dst === srcChart) continue;
            if (dst.timeScale().getVisibleRange() == null) continue;
            try { dst.timeScale().setVisibleRange(range); } catch { /* ignore */ }
          }
        } finally {
          isSyncingRef.current = false;
        }
      };
      srcChart.timeScale().subscribeVisibleTimeRangeChange(handler);
    }

    // Also subscribe price and equity charts to sync to new indicator panes.
    // Track these so they can be unsubscribed on cleanup — otherwise each
    // pane-config change permanently accumulates handlers on the long-lived
    // top/equity charts.
    const priceEquityHandlers: Array<[IChartApi, (range: IRange<Time> | null) => void]> = [];
    for (const srcChart of [topChart, equityChart]) {
      if (newIndicatorCharts.length === 0) break;
      const handler = (range: IRange<Time> | null) => {
        if (isSyncingRef.current || !range || range.from == null || range.to == null) return;
        isSyncingRef.current = true;
        try {
          for (const dst of newIndicatorCharts) {
            if (dst.timeScale().getVisibleRange() == null) continue;
            try { dst.timeScale().setVisibleRange(range); } catch { /* ignore */ }
          }
        } finally {
          isSyncingRef.current = false;
        }
      };
      srcChart.timeScale().subscribeVisibleTimeRangeChange(handler);
      priceEquityHandlers.push([srcChart, handler]);
    }

    // Cleanup: remove the indicator charts this effect created and detach the
    // sync handlers added to the (long-lived) top and equity charts.
    // The main effect's cleanup handles topChart and equityChart removal.
    return () => {
      for (const [c, h] of priceEquityHandlers) {
        try { c.timeScale().unsubscribeVisibleTimeRangeChange(h); } catch { /* ignore */ }
      }
      for (const ic of newIndicatorCharts) {
        try { ic.remove(); } catch { /* already removed by next run */ }
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming, priceOverlays, indicatorPanes, mode]);

  // ── Imperative handle ─────────────────────────────────

  useEffect(() => {
    for (const chart of chartsRef.current) chart.applyOptions({ localization: { locale: lang } });
  }, [lang]);

  useImperativeHandle(ref, () => ({
    appendEquity(point: EquityPoint) {
      const series = equitySeriesRef.current;
      if (!series) return;
      series.update({ time: point.time as Time, value: point.value });
    },

    appendPrice(point: PricePoint) {
      const series = priceLineRef.current;
      if (!series) return;
      series.update({ time: point.time as Time, value: point.value });
    },

    appendBar(bar: BarItem) {
      const series = candlestickRef.current;
      if (!series) return;
      series.update({
        time: bar.time as Time,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
      });

    },

    initBars(bars: BarItem[]) {
      const series = candlestickRef.current;
      if (!series) return;
      const sorted = [...bars].sort((a, b) => a.time - b.time);
      series.setData(
        sorted.map((b) => ({
          time: b.time as Time,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
        })),
      );
      equitySeriesRef.current?.setData(
        sorted.map((b) => ({ time: b.time as Time })),
      );
      for (const c of chartsRef.current) {
        try { c.timeScale().setVisibleLogicalRange({from: sorted.length - Math.max(35, Math.floor((wrapperRef.current?.clientWidth ?? 720) / 8)), to: sorted.length + 4}); } catch { /* ignore */ }
      }
    },

    replaceBars(bars: BarItem[]) {
      const series = candlestickRef.current;
      if (!series) return;
      const sorted = [...bars].sort((a, b) => a.time - b.time);
      series.setData(
        sorted.map((b) => ({
          time: b.time as Time,
          open: b.open,
          high: b.high,
          low: b.low,
          close: b.close,
        })),
      );
      if (chartsRef.current.length > 0) chartsRef.current[0].timeScale().scrollToRealTime();
    },

    setMarkers(markers: ChartMarker[]) {
      const plugin = markersPluginRef.current;
      if (!plugin) return;
      const converted: SeriesMarker<Time>[] = markers
        .map((m) => ({
          time: m.time as Time,
          position: m.position,
          shape: m.shape,
          text: tr(m.text ?? ""),
          color: m.color ?? "#94a3b8",
        }))
        .sort((a, b) => (a.time as number) - (b.time as number));
      plugin.setMarkers(converted);
    },

    reset() {
      if (candlestickRef.current) candlestickRef.current.setData([]);
      if (priceLineRef.current) priceLineRef.current.setData([]);
      if (equitySeriesRef.current) equitySeriesRef.current.setData([]);
      if (markersPluginRef.current) markersPluginRef.current.setMarkers([]);
      // Clear all overlay and indicator series
      for (const series of seriesMapRef.current.values()) {
        try { series.setData([]); } catch { /* ignore */ }
      }
    },

    appendIndicatorPoint(seriesId: string, point: { time: number; value: number }) {
      const series = seriesMapRef.current.get(seriesId);
      if (!series) return;
      try {
        (series as ISeriesApi<"Line">).update({ time: point.time as Time, value: point.value });
      } catch { /* series may be histogram — try generic update */ }
    },

    setIndicatorData(seriesId: string, points: { time: number; value: number }[]) {
      const series = seriesMapRef.current.get(seriesId);
      if (!series) return;
      try {
        (series as ISeriesApi<"Line">).setData(
          points.map((p) => ({ time: p.time as Time, value: p.value })),
        );
      } catch { /* ignore */ }
    },
  }));

  // ── Render ─────────────────────────────────────────────

  const separatorColor = "#e9eeee";

  return (
    <div ref={wrapperRef} className={`w-full ${fitHeight ? "h-full" : ""}`}>
      <div ref={topContainerRef} style={fitHeight ? undefined : { height: heightTop }} />
      {indicatorPanes.map((pane, i) => (
        <div key={pane.paneId} className="relative">
          <div className="h-px" style={{ background: separatorColor }} />
          <div
            ref={(el) => { indicatorContainerRefs.current[i] = el; }}
            style={fitHeight ? undefined : { height: INDICATOR_PANE_FIXED_HEIGHT }}
          />
          <PaneLegend pane={pane} values={hoverValues} />
        </div>
      ))}
      <div className="h-px" style={{ background: separatorColor, display: hideEquity ? "none" : undefined }} />
      <div ref={bottomContainerRef} style={hideEquity ? { display: "none" } : fitHeight ? undefined : { height: heightBottom }} />
    </div>
  );
});

function legendValue(cfg: PaneSeriesConfig, values: Record<string, number>) {
  const value = values[cfg.seriesId] ?? cfg.data?.[cfg.data.length - 1]?.value;
  if (value == null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  return value.toLocaleString("en-US", { maximumFractionDigits: abs >= 1000 ? 1 : abs >= 1 ? 2 : 4 });
}

/** Name, parameters and series key for one indicator pane. */
function PaneLegend({ pane, values }: { pane: IndicatorPaneConfig; values: Record<string, number> }) {
  return <div className="pointer-events-none absolute left-2 right-[76px] top-1 z-10">
    <IndicatorLegend groups={[{id:pane.paneId,name:pane.title ?? "",fields:pane.series.map(cfg => ({
      id:cfg.seriesId,label:cfg.label,color:cfg.color,value:legendValue(cfg,values),
    }))}]} />
  </div>;
}
