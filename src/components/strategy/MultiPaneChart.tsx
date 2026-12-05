"use client";

import { IndicatorLegend } from "./IndicatorLegend";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import {
  computeDisplay, displayLayout, heikinAshi, type ChartType, type DisplayIndicator, type DisplayPoint,
} from "@/lib/chart/display-indicators";
import { buildMarkers, levelLanes, selectedLevels } from "@/lib/chart/trade-markers";

export { buildMarkers, levelLanes };
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useImperativeHandle,
  useMemo,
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
  BarSeries,
  AreaSeries,
  BaselineSeries,
  LineStyle,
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
  fills?: Array<{ time: string; pnl: number; price?: number }> | null;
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
  /** Per-point color overrides the series color (histogram bars). */
  data?: { time: number; value: number; color?: string }[];
  /** Compact volume formatting on the pane's price scale. */
  volume?: boolean;
};

/** Config for a complete indicator sub-pane (separate from price). */
export type IndicatorPaneConfig = {
  paneId: string;
  /** Pane heading, e.g. "RSI (period 14)". */
  title?: string;
  /** Height relative to the price pane; default 0.6. */
  heightRatio?: number;
  series: PaneSeriesConfig[];
  /** Display indicator key: the pane legend offers to remove it. */
  removable?: string;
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
  /** How the price series is drawn. */
  chartType?: ChartType;
  /** Display-only indicators computed from the bars (Volume, SMA, …). */
  displayIndicators?: DisplayIndicator[];
  /** The trade picked in the trade list: labelled with prices and its levels. */
  selectedTrade?: ChartTrade | null;
  /** Draw stop/target segments for every trade. */
  showTradeLevels?: boolean;
  /** Remove a display indicator (pane legend close button). */
  onRemoveDisplay?: (key: string) => void;
};

const INACTIVE_BAR = "rgba(140,150,150,0.5)";

const LINE_COLOR = "#22a293";

/** Adds the price series for a chart type. */
function addPrimarySeries(chart: IChartApi, type: ChartType): ISeriesApi<SeriesType> {
  const theme = chartTheme();
  let series: ISeriesApi<SeriesType>;
  switch (type) {
    case "hollow":
      series = chart.addSeries(CandlestickSeries, {
        upColor: "rgba(0,0,0,0)", downColor: theme.down, borderUpColor: theme.up, borderDownColor: theme.down,
        wickUpColor: theme.up, wickDownColor: theme.down, borderVisible: true,
      }) as unknown as ISeriesApi<SeriesType>;
      break;
    case "bars":
      series = chart.addSeries(BarSeries, { upColor: theme.up, downColor: theme.down, thinBars: false }) as unknown as ISeriesApi<SeriesType>;
      break;
    case "line":
      series = chart.addSeries(LineSeries, { color: LINE_COLOR, lineWidth: 2 }) as unknown as ISeriesApi<SeriesType>;
      break;
    case "area":
      series = chart.addSeries(AreaSeries, {
        lineColor: LINE_COLOR, lineWidth: 2, topColor: "rgba(34,162,147,0.28)", bottomColor: "rgba(34,162,147,0.02)",
      }) as unknown as ISeriesApi<SeriesType>;
      break;
    case "baseline":
      series = chart.addSeries(BaselineSeries, {
        lineWidth: 2,
        topLineColor: theme.up, topFillColor1: "rgba(25,150,112,0.24)", topFillColor2: "rgba(25,150,112,0.02)",
        bottomLineColor: theme.down, bottomFillColor1: "rgba(215,92,117,0.02)", bottomFillColor2: "rgba(215,92,117,0.24)",
      }) as unknown as ISeriesApi<SeriesType>;
      break;
    default: // candles, heikinAshi
      series = chart.addSeries(CandlestickSeries, {
        upColor: theme.up, downColor: theme.down, borderVisible: true, wickUpColor: theme.up, wickDownColor: theme.down,
      }) as unknown as ISeriesApi<SeriesType>;
  }
  return series;
}

const sortedBarsFor = (bars?: BarItem[]) => (bars?.length ? [bars.reduce((a, b) => (b.time > a.time ? b : a))] : []);

/** Price format for a market's level: the price series and overlays share it (it labels the price scale). */
function priceFormatOf(bars: BarItem[]) {
  const c = Math.abs(bars[bars.length - 1]?.close ?? 1);
  const precision = c >= 1 ? 2 : c >= 0.01 ? 4 : 6;
  return { type: "price" as const, precision, minMove: 1 / 10 ** precision };
}

const OHLC_TYPES: ReadonlySet<ChartType> = new Set(["candles", "hollow", "bars", "heikinAshi"]);

/** Series data for bars (ascending) in a chart type; out-of-window bars greyed where the type allows. */
function primaryData(bars: BarItem[], type: ChartType, activeRange?: { from: number; to: number } | null) {
  const src = type === "heikinAshi" ? heikinAshi(bars) : bars;
  return src.map((b) => {
    const outside = !!activeRange && (b.time < activeRange.from || b.time > activeRange.to);
    if (OHLC_TYPES.has(type)) {
      return {
        time: b.time as Time, open: b.open, high: b.high, low: b.low, close: b.close,
        ...(outside && (type === "bars" ? { color: INACTIVE_BAR } : { color: INACTIVE_BAR, wickColor: INACTIVE_BAR, borderColor: INACTIVE_BAR })),
      };
    }
    return { time: b.time as Time, value: b.close, ...(outside && type === "line" && { color: INACTIVE_BAR }) };
  });
}

/** One streamed bar's point; Heikin Ashi needs the previous Heikin Ashi candle. */
function primaryPoint(bar: BarItem, type: ChartType, prevHa?: BarItem) {
  if (type === "heikinAshi") {
    const close = (bar.open + bar.high + bar.low + bar.close) / 4;
    const open = prevHa ? (prevHa.open + prevHa.close) / 2 : (bar.open + bar.close) / 2;
    return { time: bar.time as Time, open, close, high: Math.max(bar.high, open, close), low: Math.min(bar.low, open, close) };
  }
  if (OHLC_TYPES.has(type)) return { time: bar.time as Time, open: bar.open, high: bar.high, low: bar.low, close: bar.close };
  return { time: bar.time as Time, value: bar.close };
}

/**
 * A blank series holding every candle time. Stacked panes are separate charts
 * synced by time; panes whose indicator starts later (warm-up) would otherwise
 * have fewer time points than the price pane, and syncing ranges between
 * mismatched time scales drifts and clamps the view.
 */
/** Every time point any series of the chart stack uses. */
function unionTimes(bars: BarItem[], overlays: PaneSeriesConfig[], panes: IndicatorPaneConfig[]): number[] {
  const set = new Set<number>(bars.map((b) => b.time));
  for (const o of overlays) for (const p of o.data ?? []) set.add(p.time);
  for (const pane of panes) for (const sr of pane.series) for (const p of sr.data ?? []) set.add(p.time);
  return [...set].sort((a, b) => a - b);
}

function addTimeBase(chart: IChartApi, times: number[]) {
  const s = chart.addSeries(LineSeries, { lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null });
  if (times.length) s.setData(times.map((t) => ({ time: t as Time })));
  return s;
}

/**
 * Mirror one chart's view onto another. The price chart and indicator panes
 * hold the same time points (see addTimeBase, unionTimes), so their logical ranges map one
 * to one, including the blank space right of the last candle, which a time
 * range cannot express. Other charts (equity) follow by time.
 */
function mirrorRange(src: IChartApi, dst: IChartApi, range: IRange<Time>, aligned: boolean) {
  const logical = aligned ? src.timeScale().getVisibleLogicalRange() : null;
  if (logical) dst.timeScale().setVisibleLogicalRange(logical);
  else dst.timeScale().setVisibleRange(range);
}

const toSeriesPoint = (p: { time: number; value: number; color?: string }) =>
  ({ time: p.time as Time, value: p.value, ...(p.color ? { color: p.color } : {}) });

function addPaneSeries(chart: IChartApi, s: PaneSeriesConfig) {
  const series = s.type === "histogram"
    ? chart.addSeries(HistogramSeries, {
        color: s.color,
        ...(s.volume && { priceFormat: { type: "volume" as const }, priceLineVisible: false }),
      })
    : chart.addSeries(LineSeries, {
        color: s.color,
        lineWidth: 1,
        ...(s.volume
          ? { priceFormat: { type: "volume" as const }, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }
          : { priceFormat: { type: "price" as const, precision: 4, minMove: 0.0001 } }),
      });
  if (s.data && s.data.length > 0) series.setData(s.data.map(toSeriesPoint));
  return series as unknown as ISeriesApi<SeriesType>;
}

/** Display indicators as overlay series and panes (with data when bars are given). */
function displaySeries(indicators: DisplayIndicator[], bars: BarItem[] | null) {
  const overlays: PaneSeriesConfig[] = [];
  const panes: IndicatorPaneConfig[] = [];
  for (const ind of indicators) {
    const r = bars ? computeDisplay(ind, bars) : displayLayout(ind);
    if (!r) continue;
    const volume = ind.id === "volume";
    const series = r.series.map((s) => ({ ...s, volume, label: r.pane === "overlay" && r.series.length > 1 ? `${r.name} · ${s.label}` : s.label }));
    if (r.pane === "overlay") overlays.push(...series.map((s) => ({ ...s, label: r.series.length > 1 ? s.label : r.name })));
    else panes.push({ paneId: `d:${ind.key}`, title: r.name, heightRatio: volume ? 0.28 : 0.45, series, removable: ind.key });
  }
  return { overlays, panes };
}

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
    priceOverlays: strategyOverlays = [],
    indicatorPanes: strategyPanes = [],
    hideEquity = false,
    activeRange,
    visibleRange,
    chartType = "candles",
    displayIndicators,
    selectedTrade,
    showTradeLevels = false,
    onRemoveDisplay,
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

  // Display indicators: computed from the bars when static; in streaming mode
  // only their layout is fixed here and the data follows the streamed bars.
  const displayKey = JSON.stringify(displayIndicators ?? []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const displays = useMemo(() => displayIndicators ?? [], [displayKey]);
  const display = useMemo(
    () => displaySeries(displays, streaming ? null : [...(bars ?? [])].sort((a, b) => a.time - b.time)),
    [displays, streaming, bars],
  );
  const priceOverlays = useMemo(() => [...strategyOverlays, ...display.overlays], [strategyOverlays, display.overlays]);
  const indicatorPanes = useMemo(() => [...display.panes, ...strategyPanes], [display.panes, strategyPanes]);
  const overlaysRef = useRef(priceOverlays);
  overlaysRef.current = priceOverlays;
  const panesRef = useRef(indicatorPanes);
  panesRef.current = indicatorPanes;
  const chartTypeRef = useRef(chartType);
  chartTypeRef.current = chartType;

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

  // The price series (any chart type) and its candles by time.
  const primaryRef = useRef<ISeriesApi<SeriesType> | null>(null);
  const barByTimeRef = useRef<Map<number, BarItem>>(new Map());
  const priceLineRef = useRef<ISeriesApi<"Line"> | null>(null);
  const equitySeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const markersPluginRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  // Streaming: the bars received so far, their Heikin Ashi candles and the markers set.
  const streamBarsRef = useRef<BarItem[]>([]);
  const streamHaRef = useRef<BarItem[]>([]);
  const streamMarkersRef = useRef<SeriesMarker<Time>[]>([]);
  const streamDisplayRef = useRef<Map<string, DisplayPoint[]>>(new Map());
  const timeBasesRef = useRef<Array<ISeriesApi<"Line">>>([]);
  const [streamTick, setStreamTick] = useState(0);
  const displayFrameRef = useRef(0);

  // Named series map for overlay + indicator series: seriesId → ISeriesApi
  const seriesMapRef = useRef<Map<string, ISeriesApi<SeriesType>>>(new Map());

  // Sync guard to prevent infinite loop
  const isSyncingRef = useRef(false);
  // The chart whose range others follow: the price chart, or a pane the user
  // is scrolling. Panes never push their own (programmatic) range changes,
  // e.g. a freshly built pane reporting a range before it has candles.
  const driverRef = useRef<IChartApi | null>(null);
  const driveOn = useCallback((el: HTMLElement, chart: IChartApi) => {
    const take = () => { driverRef.current = chart; };
    for (const type of ["pointerdown", "wheel", "touchstart"] as const) el.addEventListener(type, take, { capture: true, passive: true });
    return () => { for (const type of ["pointerdown", "wheel", "touchstart"] as const) el.removeEventListener(type, take, true); };
  }, []);
  // Hovered value per indicator series, shown in each pane's legend.
  const [hoverValues, setHoverValues] = useState<Record<string, number>>({});
  const appliedRangeKey = useRef<number | null>(null);

  /** Streaming: recompute display indicators from the streamed bars. */
  const displaysRef = useRef(displays);
  displaysRef.current = displays;
  const refreshStreamDisplay = useCallback(() => {
    cancelAnimationFrame(displayFrameRef.current);
    displayFrameRef.current = requestAnimationFrame(() => {
      const bars = streamBarsRef.current;
      const data = new Map<string, DisplayPoint[]>();
      for (const ind of displaysRef.current) {
        const r = computeDisplay(ind, bars);
        for (const s of r?.series ?? []) {
          data.set(s.seriesId, s.data);
          try { seriesMapRef.current.get(s.seriesId)?.setData(s.data.map(toSeriesPoint)); } catch { /* removed */ }
        }
      }
      streamDisplayRef.current = data;
      setStreamTick((n) => n + 1);
    });
  }, []);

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
    timeBasesRef.current = [];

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
    const sortedBars = [...(bars ?? [])].sort((a, b) => a.time - b.time);
    barByTimeRef.current = new Map(sortedBars.map((b) => [b.time, b]));
    const levelSeries: Array<ISeriesApi<"Line">> = [];
    let applyMarkerLabels: ((spacing: number) => void) | null = null;

    if (useCandlestick) {
      const type = streaming ? chartTypeRef.current : chartType;
      const ps = addPrimarySeries(topChart, type);
      primaryRef.current = ps;
      if (sortedBars.length > 0) ps.applyOptions({ priceFormat: priceFormatOf(sortedBars) });
      if (sortedBars.length > 0) ps.setData(primaryData(sortedBars, type, activeRange));
      if (streaming && streamBarsRef.current.length) ps.setData(primaryData(streamBarsRef.current, type));

      // Trade markers: short labels only once candles are wide enough to read them.
      const tradeList = trades ?? [];
      const selected = selectedTrade && tradeList.includes(selectedTrade) ? selectedTrade : null;
      const withLabels = buildMarkers(tradeList, sortedBars, intervalSeconds, { selected, labels: true, tr });
      const bare = buildMarkers(tradeList, sortedBars, intervalSeconds, { selected, labels: false, tr });
      if (!selected && selectedLabel && bars?.some(b => b.time === focusTime)) {
        const spot = { time: focusTime as Time, position: "aboveBar" as const, shape: "circle" as const, color: "#007f75", text: selectedLabel };
        for (const list of [withLabels, bare]) { list.push(spot); list.sort((a, b) => Number(a.time) - Number(b.time)); }
      }
      const plugin = createSeriesMarkers(ps, streaming ? shownStreamMarkers() : bare);
      markersPluginRef.current = plugin;
      if (!streaming && tradeList.length) {
        let shown: boolean | null = null;
        applyMarkerLabels = (spacing: number) => {
          const want = spacing >= 9;
          if (want === shown) return;
          shown = want;
          plugin.setMarkers(want ? withLabels : bare);
        };
      }

      // Stop/target segments: all trades (faint) and the selected trade (labelled on the price scale).
      if (!streaming && sortedBars.length) {
        if (showTradeLevels) {
          for (const kind of ["sl", "tp"] as const) {
            for (const lane of levelLanes(tradeList, sortedBars, intervalSeconds, kind)) {
              const s = topChart.addSeries(LineSeries, {
                color: kind === "sl" ? "rgba(215,92,117,0.55)" : "rgba(25,150,112,0.55)",
                lineWidth: 1, lineStyle: LineStyle.Dashed,
                priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
                autoscaleInfoProvider: () => null,
              });
              s.setData(lane as Parameters<typeof s.setData>[0]);
              levelSeries.push(s);
            }
          }
        }
        if (selected) {
          for (const level of selectedLevels(selected, sortedBars, intervalSeconds)) {
            const color = level.kind === "sl" ? "#d75c75" : level.kind === "tp" ? "#199670" : "#5b6b69";
            const s = topChart.addSeries(LineSeries, {
              color, lineWidth: level.kind === "entry" ? 1 : 2,
              lineStyle: level.kind === "entry" ? LineStyle.Dotted : LineStyle.Dashed,
              priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false,
              title: tr(level.label),
              pointMarkersVisible: level.points.length === 1,
            });
            s.setData(level.points);
            levelSeries.push(s);
          }
        }
      }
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
        priceFormat: priceFormatOf(streaming ? streamBarsRef.current : sortedBarsFor(bars)),
      });
      if (overlay.data && overlay.data.length > 0) {
        s.setData(overlay.data.map((p) => ({ time: p.time as Time, value: p.value })));
      }
      seriesMapRef.current.set(overlay.seriesId, s as unknown as ISeriesApi<SeriesType>);
    }

    // ─ Indicator panes ───────────────────────────────────
    // Every chart in the stack holds the same time points (see addTimeBase).
    const stackTimes = unionTimes(streaming ? streamBarsRef.current : sortedBars, priceOverlays, indicatorPanes);
    timeBasesRef.current.push(addTimeBase(topChart, stackTimes));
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

      timeBasesRef.current.push(addTimeBase(indChart, stackTimes));
      for (const s of pane.series) seriesMapRef.current.set(s.seriesId, addPaneSeries(indChart, s));
    }
    if (streaming && displays.length) refreshStreamDisplay();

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
    driverRef.current = topChart;
    const undrive = [
      driveOn(topEl, topChart),
      driveOn(bottomEl, bottomChart),
      ...indicatorCharts.map((c, i) => { const el = indicatorContainerRefs.current[i]; return el ? driveOn(el, c) : () => undefined; }),
    ];
    const follows = (src: IChartApi) => src === topChart || driverRef.current === src;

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

    // Marker labels and the baseline's base level follow the visible candles.
    const onLogicalRange = (r: IRange<number> | null) => {
      if (!r) return;
      const plotWidth = topChart.timeScale().width();
      applyMarkerLabels?.(plotWidth / Math.max(1, r.to - r.from));
      const ps = primaryRef.current;
      const type = streaming ? chartTypeRef.current : chartType;
      if (type === "baseline" && ps) {
        const list = streaming ? streamBarsRef.current : sortedBars;
        const first = list[Math.max(0, Math.min(list.length - 1, Math.ceil(r.from)))];
        if (first) ps.applyOptions({ baseValue: { type: "price", price: first.close } });
      }
    };
    topChart.timeScale().subscribeVisibleLogicalRangeChange(onLogicalRange);
    onLogicalRange(topChart.timeScale().getVisibleLogicalRange());

    // ── TimeScale sync (N charts) ──────────────────────────
    // Each chart's time-range change propagates to every other chart.
    const rangeHandlers: Array<[IChartApi, (logical: IRange<number> | null) => void]> = [];

    for (const srcChart of allCharts) {
      const handler = (logical: IRange<number> | null) => {
        const range = logical ? srcChart.timeScale().getVisibleRange() : null;
        if (
          isSyncingRef.current ||
          !range ||
          range.from == null ||
          range.to == null
        ) return;
        if (!follows(srcChart)) return;
        isSyncingRef.current = true;
        try {
          for (const dstChart of allCharts) {
            if (dstChart === srcChart) continue;
            // Streaming panes are rebuilt in place; never touch a removed chart.
            if (!chartsRef.current.includes(dstChart)) continue;
            if (dstChart.timeScale().getVisibleRange() == null) continue;
            try { mirrorRange(srcChart, dstChart, range, srcChart !== bottomChart && dstChart !== bottomChart); } catch { /* empty */ }
          }
        } finally {
          isSyncingRef.current = false;
        }
      };
      srcChart.timeScale().subscribeVisibleLogicalRangeChange(handler);
      rangeHandlers.push([srcChart, handler]);
    }

    // ── Crosshair sync (N charts) ──────────────────────────
    // When the user moves the crosshair on any chart, mirror it onto all others.
    // Each chart needs a "representative" series to pass to setCrosshairPosition.
    const primarySeriesMap = new Map<IChartApi, ISeriesApi<SeriesType>>();
    for (let pi = 0; pi < indicatorPanes.length; pi++) {
      const pane = indicatorPanes[pi];
      const indChart = indicatorCharts[pi];
      if (!indChart || pane.series.length === 0) continue;
      const firstSeriesId = pane.series[0].seriesId;
      const firstSeries = seriesMapRef.current.get(firstSeriesId);
      if (firstSeries) primarySeriesMap.set(indChart, firstSeries);
    }
    primarySeriesMap.set(bottomChart, eqSeries as unknown as ISeriesApi<SeriesType>);
    const seriesFor = (c: IChartApi) => c === topChart
      ? (primaryRef.current ?? (priceLineRef.current as unknown as ISeriesApi<SeriesType> | null))
      : primarySeriesMap.get(c);

    for (const srcChart of allCharts) {
      const handler = (param: MouseEventParams<Time>) => {
        if (isSyncingRef.current) return;
        if (srcChart === topChart && primaryRef.current) {
          // The real candle, whatever the chart type draws (line, Heikin Ashi…).
          hover.current?.(param.time != null ? barByTimeRef.current.get(Number(param.time)) : undefined);
        }
        if (indicatorPanes.length) {
          const values: Record<string, number> = {};
          if (param.time != null) {
            for (const pane of indicatorPanes) for (const cfg of pane.series) {
              const data = streaming ? streamDisplayRef.current.get(cfg.seriesId) ?? cfg.data : cfg.data;
              const value = data?.find((p) => p.time === Number(param.time))?.value;
              if (value != null) values[cfg.seriesId] = value;
            }
          }
          setHoverValues(values);
        }
        isSyncingRef.current = true;
        try {
          if (param.time) {
            for (const dstChart of allCharts) {
              if (dstChart === srcChart || !chartsRef.current.includes(dstChart)) continue;
              const dstSeries = seriesFor(dstChart);
              if (!dstSeries) continue;
              try {
                dstChart.setCrosshairPosition(0, param.time, dstSeries);
              } catch { /* setCrosshairPosition throws on empty series */ }
            }
          } else {
            for (const dstChart of allCharts) {
              if (dstChart === srcChart || !chartsRef.current.includes(dstChart)) continue;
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
        // Streaming panes are rebuilt in place: read the current layout.
        const panesNow = streaming ? panesRef.current : indicatorPanes;
        const chartsNow = streaming ? chartsRef.current.slice(1, -1) : indicatorCharts;
        const nextHeights = computeHeights(
          entry.contentRect.height,
          heightTop,
          hideEquity ? 0 : heightBottom,
          fitHeight,
          panesNow.length,
          panesNow.map((p) => p.heightRatio ?? 0.6),
          hideEquity,
        );
        if (topEl) {
          topEl.style.height = `${nextHeights.top}px`;
          topChart.applyOptions({ width: w, height: nextHeights.top });
        }
        for (let pi = 0; pi < panesNow.length; pi++) {
          const el = indicatorContainerRefs.current[pi];
          const ic = chartsNow[pi];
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
      topChart.timeScale().unsubscribeVisibleLogicalRangeChange(onLogicalRange);
      cancelAnimationFrame(alignFrameRef.current);
      cancelAnimationFrame(displayFrameRef.current);
      ro.disconnect();
      for (const off of undrive) off();
      for (const [c, h] of rangeHandlers) {
        try { c.timeScale().unsubscribeVisibleLogicalRangeChange(h); } catch { /* ignore */ }
      }
      // crosshair handlers auto-disconnect on chart remove
      if (markersPluginRef.current) {
        markersPluginRef.current.detach();
        markersPluginRef.current = null;
      }
      levelSeries.length = 0;
      for (const c of allCharts) {
        try { c.remove(); } catch { /* ignore */ }
      }
      chartsRef.current = [];
      primaryRef.current = null;
      priceLineRef.current = null;
      equitySeriesRef.current = null;
      seriesMapRef.current.clear();
    };
    // For streaming mode, chart is long-lived (deps=[]).
    // For static mode, re-create when data or pane config changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, streaming ? [] : [lang, tr, bars, intervalSeconds, equity, trades, mode, heightTop, heightBottom, fitHeight, priceOverlays, indicatorPanes, hideEquity, activeRange?.from, activeRange?.to, visibleRange?.key, chartType, selectedTrade, showTradeLevels]);

  // Streaming: switching chart type swaps the price series in place.
  const shownTypeRef = useRef(chartType);
  useEffect(() => {
    if (!streaming || shownTypeRef.current === chartType) return;
    shownTypeRef.current = chartType;
    const topChart = chartsRef.current[0];
    const old = primaryRef.current;
    if (!topChart || !old) return;
    markersPluginRef.current?.detach();
    try { topChart.removeSeries(old); } catch { /* already removed */ }
    const ps = addPrimarySeries(topChart, chartType);
    primaryRef.current = ps;
    const bars = streamBarsRef.current;
    if (bars.length) { ps.applyOptions({ priceFormat: priceFormatOf(bars) }); ps.setData(primaryData(bars, chartType)); }
    markersPluginRef.current = createSeriesMarkers(ps, shownStreamMarkers());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming, chartType]);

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
  const firstStreamLayout = useRef(true);
  useEffect(() => {
    if (!streaming) return;
    // The main effect has just built these series.
    if (firstStreamLayout.current) { firstStreamLayout.current = false; return; }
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
        priceFormat: priceFormatOf(streaming ? streamBarsRef.current : sortedBarsFor(bars)),
      });
      if (overlay.data && overlay.data.length > 0) {
        s.setData(overlay.data.map((p) => ({ time: p.time as Time, value: p.value })));
      }
      seriesMapRef.current.set(overlay.seriesId, s as unknown as ISeriesApi<SeriesType>);
    }

    // Create new indicator-pane charts.
    const newIndicatorCharts: IChartApi[] = [];
    // The price chart keeps its time base (first); panes get new ones.
    const rebuildTimes = unionTimes(streamBarsRef.current, priceOverlays, indicatorPanes);
    const topBase = timeBasesRef.current[0];
    try { topBase?.setData(rebuildTimes.map((t) => ({ time: t as Time }))); } catch { /* removed */ }
    const newBases: Array<ISeriesApi<"Line">> = topBase ? [topBase] : [];
    const undrive: Array<() => void> = [];
    const visibleRange = topChart.timeScale().getVisibleRange();
    const wrapper = wrapperRef.current;
    const heights = computeHeights(
      wrapper?.clientHeight ?? 0, heightTop, hideEquity ? 0 : heightBottom, fitHeight,
      indicatorPanes.length, indicatorPanes.map((p) => p.heightRatio ?? 0.6), hideEquity,
    );
    if (fitHeight && topContainerRef.current) {
      topContainerRef.current.style.height = `${heights.top}px`;
      topChart.applyOptions({ height: heights.top });
    }

    for (let pi = 0; pi < indicatorPanes.length; pi++) {
      const pane = indicatorPanes[pi];
      const el = indicatorContainerRefs.current[pi];
      if (!el) continue;
      const h = heights.indicators[pi] ?? INDICATOR_PANE_FIXED_HEIGHT;
      el.style.height = `${h}px`;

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
        height: h,
      });

      newBases.push(addTimeBase(indChart, rebuildTimes));
      undrive.push(driveOn(el, indChart));
      for (const s of pane.series) seriesMapRef.current.set(s.seriesId, addPaneSeries(indChart, s));
      if (visibleRange) {
        try { mirrorRange(topChart, indChart, visibleRange, streamBarsRef.current.length > 0); } catch { /* empty series */ }
      }
      newIndicatorCharts.push(indChart);
    }
    timeBasesRef.current = newBases;
    refreshStreamDisplay();

    // Update chartsRef to reflect the new layout.
    chartsRef.current = [topChart, ...newIndicatorCharts, equityChart];
    alignPriceScales();

    // Add timescale sync between new indicator charts and existing charts.
    const allUpdated = chartsRef.current;
    for (const srcChart of newIndicatorCharts) {
      const handler = (logical: IRange<number> | null) => {
        const range = logical ? srcChart.timeScale().getVisibleRange() : null;
        if (isSyncingRef.current || !range || range.from == null || range.to == null || driverRef.current !== srcChart) return;
        isSyncingRef.current = true;
        try {
          for (const dst of allUpdated) {
            if (dst === srcChart) continue;
            if (dst.timeScale().getVisibleRange() == null) continue;
            try { mirrorRange(srcChart, dst, range, dst !== equityChart); } catch { /* ignore */ }
          }
        } finally {
          isSyncingRef.current = false;
        }
      };
      srcChart.timeScale().subscribeVisibleLogicalRangeChange(handler);
    }

    // Also subscribe price and equity charts to sync to new indicator panes.
    // Track these so they can be unsubscribed on cleanup — otherwise each
    // pane-config change permanently accumulates handlers on the long-lived
    // top/equity charts.
    const priceEquityHandlers: Array<[IChartApi, (logical: IRange<number> | null) => void]> = [];
    for (const srcChart of [topChart, equityChart]) {
      if (newIndicatorCharts.length === 0) break;
      const handler = (logical: IRange<number> | null) => {
        const range = logical ? srcChart.timeScale().getVisibleRange() : null;
        if (isSyncingRef.current || !range || range.from == null || range.to == null) return;
        if (srcChart !== topChart && driverRef.current !== srcChart) return;
        isSyncingRef.current = true;
        try {
          for (const dst of newIndicatorCharts) {
            if (dst.timeScale().getVisibleRange() == null) continue;
            try { mirrorRange(srcChart, dst, range, srcChart === topChart); } catch { /* ignore */ }
          }
        } finally {
          isSyncingRef.current = false;
        }
      };
      srcChart.timeScale().subscribeVisibleLogicalRangeChange(handler);
      priceEquityHandlers.push([srcChart, handler]);
    }

    // Cleanup: remove the indicator charts this effect created and detach the
    // sync handlers added to the (long-lived) top and equity charts.
    // The main effect's cleanup handles topChart and equityChart removal.
    return () => {
      for (const off of undrive) off();
      if (driverRef.current && newIndicatorCharts.includes(driverRef.current)) driverRef.current = topChart;
      for (const [c, h] of priceEquityHandlers) {
        try { c.timeScale().unsubscribeVisibleLogicalRangeChange(h); } catch { /* ignore */ }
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

  /**
   * Streaming markers within the streamed candles: a trade older than the
   * first candle would otherwise be drawn piled up on it.
   */
  const shownStreamMarkers = () => {
    const first = streamBarsRef.current[0]?.time;
    return first == null ? streamMarkersRef.current : streamMarkersRef.current.filter((m) => Number(m.time) >= first);
  };

  /** Streaming: replace all bars. */
  const setStreamBars = (bars: BarItem[]) => {
    const sorted = [...bars].sort((a, b) => a.time - b.time);
    streamBarsRef.current = sorted;
    streamHaRef.current = heikinAshi(sorted);
    barByTimeRef.current = new Map(sorted.map((b) => [b.time, b]));
    const format = priceFormatOf(sorted);
    primaryRef.current?.applyOptions({ priceFormat: format });
    for (const o of overlaysRef.current) seriesMapRef.current.get(o.seriesId)?.applyOptions({ priceFormat: format });
    primaryRef.current?.setData(primaryData(sorted, chartTypeRef.current));
    const times = unionTimes(sorted, overlaysRef.current, panesRef.current).map((t) => ({ time: t as Time }));
    for (const base of timeBasesRef.current) { try { base.setData(times); } catch { /* removed */ } }
    markersPluginRef.current?.setMarkers(shownStreamMarkers());
    if (displaysRef.current.length) refreshStreamDisplay();
    return sorted;
  };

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
      const series = primaryRef.current;
      if (!series) return;
      const list = streamBarsRef.current;
      const ha = streamHaRef.current;
      const last = list[list.length - 1];
      if (last && bar.time < last.time) return; // older than the stream: ignored, as the series would reject it
      if (last && bar.time === last.time) { list[list.length - 1] = bar; ha.pop(); } else list.push(bar);
      const point = primaryPoint(bar, chartTypeRef.current, ha[ha.length - 1]);
      ha.push(primaryPoint(bar, "heikinAshi", ha[ha.length - 1]) as unknown as BarItem);
      barByTimeRef.current.set(bar.time, bar);
      series.update(point as Parameters<typeof series.update>[0]);
      for (const base of timeBasesRef.current) { try { base.update({ time: bar.time as Time }); } catch { /* removed */ } }
      if (displaysRef.current.length) refreshStreamDisplay();
    },

    initBars(bars: BarItem[]) {
      if (!primaryRef.current) return;
      const sorted = setStreamBars(bars);
      equitySeriesRef.current?.setData(
        sorted.map((b) => ({ time: b.time as Time })),
      );
      for (const c of chartsRef.current) {
        try { c.timeScale().setVisibleLogicalRange({from: sorted.length - Math.max(35, Math.floor((wrapperRef.current?.clientWidth ?? 720) / 8)), to: sorted.length + 4}); } catch { /* ignore */ }
      }
    },

    replaceBars(bars: BarItem[]) {
      if (!primaryRef.current) return;
      setStreamBars(bars);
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
      streamMarkersRef.current = converted;
      plugin.setMarkers(shownStreamMarkers());
    },

    reset() {
      streamBarsRef.current = [];
      streamHaRef.current = [];
      streamMarkersRef.current = [];
      barByTimeRef.current = new Map();
      if (primaryRef.current) primaryRef.current.setData([]);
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
  // Streaming display panes: legend values come from the streamed bars.
  void streamTick;
  const legendPanes = streaming
    ? indicatorPanes.map((p) => ({ ...p, series: p.series.map((s) => ({ ...s, data: streamDisplayRef.current.get(s.seriesId) ?? s.data })) }))
    : indicatorPanes;

  return (
    <div ref={wrapperRef} className={`w-full ${fitHeight ? "h-full" : ""}`}>
      <div ref={topContainerRef} style={fitHeight ? undefined : { height: heightTop }} />
      {legendPanes.map((pane, i) => (
        <div key={pane.paneId} className="relative">
          <div className="h-px" style={{ background: separatorColor }} />
          <div
            ref={(el) => { indicatorContainerRefs.current[i] = el; }}
            style={fitHeight ? undefined : { height: INDICATOR_PANE_FIXED_HEIGHT }}
          />
          <PaneLegend pane={pane} values={hoverValues} onRemove={pane.removable && onRemoveDisplay ? () => onRemoveDisplay(pane.removable!) : undefined} />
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
  if (cfg.volume && abs >= 1000) {
    return value.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 2 });
  }
  return value.toLocaleString("en-US", { maximumFractionDigits: abs >= 1000 ? 1 : abs >= 1 ? 2 : 4 });
}

/** Name, parameters and series key for one indicator pane. */
function PaneLegend({ pane, values, onRemove }: { pane: IndicatorPaneConfig; values: Record<string, number>; onRemove?: () => void }) {
  const tr = useUITranslation();
  return <div className="pointer-events-none absolute left-2 right-[76px] top-1 z-10 flex items-start gap-1">
    <div className="min-w-0">
      <IndicatorLegend groups={[{id:pane.paneId,name:pane.title ?? "",fields:pane.series.map(cfg => ({
        id:cfg.seriesId,label:cfg.label,color:cfg.color,value:legendValue(cfg,values),
      }))}]} />
    </div>
    {onRemove && (
      <button type="button" onClick={onRemove} title={tr("Remove indicator")} aria-label={tr("Remove {name}", { name: pane.title ?? "" })}
        className="pointer-events-auto grid h-[18px] w-[18px] shrink-0 place-items-center rounded text-ink-3 hover:bg-surface-alt hover:text-ink-1">
        <svg width="9" height="9" viewBox="0 0 10 10" aria-hidden="true"><path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" /></svg>
      </button>
    )}
  </div>;
}
