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

const toSeriesPoint = (p: { time: number; value: number; color?: string }) =>
  ({ time: p.time as Time, value: p.value, ...(p.color ? { color: p.color } : {}) });

function addPaneSeries(chart: IChartApi, s: PaneSeriesConfig, paneIndex: number) {
  const series = s.type === "histogram"
    ? chart.addSeries(HistogramSeries, {
        color: s.color,
        ...(s.volume && { priceFormat: { type: "volume" as const }, priceLineVisible: false }),
      }, paneIndex)
    : chart.addSeries(LineSeries, {
        color: s.color,
        lineWidth: 1,
        ...(s.volume
          ? { priceFormat: { type: "volume" as const }, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }
          : { priceFormat: { type: "price" as const, precision: 4, minMove: 0.0001 } }),
      }, paneIndex);
  if (s.data && s.data.length > 0) series.setData(s.data.map(toSeriesPoint));
  return series as unknown as ISeriesApi<SeriesType>;
}

function addOverlaySeries(chart: IChartApi, overlay: PaneSeriesConfig, bars: BarItem[]) {
  const s = chart.addSeries(LineSeries, {
    color: overlay.color,
    priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
    autoscaleInfoProvider: () => null,
    lineWidth: 1,
    priceFormat: priceFormatOf(bars),
  });
  if (overlay.data && overlay.data.length > 0) s.setData(overlay.data.map((p) => ({ time: p.time as Time, value: p.value })));
  return s as unknown as ISeriesApi<SeriesType>;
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

const SEPARATOR = "#e9eeee";

function chartTheme() {
  return {
    layout: {
      background: { type: ColorType.Solid as const, color: "#ffffff" },
      textColor: "#2f3837",
      fontSize: 12,
      fontFamily: "Inter, system-ui, sans-serif",
      // Stacked panes share one time axis and one price-axis width; the
      // dividers between them can be dragged to resize.
      panes: { enableResize: true, separatorColor: SEPARATOR, separatorHoverColor: "rgba(34,162,147,0.25)" },
    },
    grid: {
      vertLines: { color: "rgba(255,255,255,0)" },
      horzLines: { color: "#eef2f2", style: 0 },
    },
    crosshair: {
      vertLine: { color: "#a8b0b0", labelBackgroundColor: "#2f3837" },
      horzLine: { color: "#a8b0b0", labelBackgroundColor: "#2f3837" },
    },
    border: "#e9eeee",
    up: "#199670",
    down: "#d75c75",
    equity: "#22a293",
  };
}

// ── Component ────────────────────────────────────────────────

const DEFAULT_TOP = 320;
const DEFAULT_BOTTOM = 180;
/** Fixed pane height when the chart does not fill its container. */
const INDICATOR_PANE_FIXED_HEIGHT = 120;
const EQUITY_ID = "__equity";
const PRICE_ID = "__price";

/**
 * Market chart: price on top and every indicator (and, optionally, equity)
 * as a pane of the same chart, like Hyperliquid's: one time axis at the
 * bottom, one price-axis width so all panes line up, one crosshair through
 * every pane, resizable dividers and a compact legend at each pane's top left.
 */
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
  const containerRef = useRef<HTMLDivElement>(null);
  // A pane with no equity height requested is no pane at all.
  const showEquity = !hideEquity && heightBottom > 0;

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

  const chartRef = useRef<IChartApi | null>(null);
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
  const [streamTick, setStreamTick] = useState(0);
  const displayFrameRef = useRef(0);
  // Overlay + indicator series by id.
  const seriesMapRef = useRef<Map<string, ISeriesApi<SeriesType>>>(new Map());
  // Pane sizes the user dragged, by pane id, kept across rebuilds.
  const stretchRef = useRef<Map<string, number>>(new Map());
  // Where each indicator pane starts (px from the chart top), for its legend.
  const [paneTops, setPaneTops] = useState<number[]>([]);
  const [hoverValues, setHoverValues] = useState<Record<string, number>>({});
  const appliedRangeKey = useRef<number | null>(null);
  // Re-observes the pane elements after panes are rebuilt.
  const watchRef = useRef<(() => void) | null>(null);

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

  /** Pane ids top to bottom: price, indicators, equity. */
  const paneIds = useCallback((panes: IndicatorPaneConfig[]) => [PRICE_ID, ...panes.map((p) => p.paneId), ...(showEquity ? [EQUITY_ID] : [])], [showEquity]);

  /** Remember dragged pane sizes before a rebuild. */
  const rememberStretch = useCallback((chart: IChartApi, ids: string[]) => {
    try { chart.panes().forEach((p, i) => { if (ids[i]) stretchRef.current.set(ids[i], p.getStretchFactor()); }); } catch { /* disposed */ }
  }, []);

  /** Pane sizes: remembered ones, else price 1 and each pane its ratio. */
  const applyStretch = useCallback((chart: IChartApi, panes: IndicatorPaneConfig[]) => {
    const ids = paneIds(panes);
    const fixed = !fitHeight;
    const defaults = [
      fixed ? heightTop : 1,
      ...panes.map((p) => (fixed ? INDICATOR_PANE_FIXED_HEIGHT : p.heightRatio ?? 0.6)),
      ...(showEquity ? [fixed ? heightBottom : 0.4] : []),
    ];
    const list = chart.panes();
    list.forEach((p, i) => {
      const f = stretchRef.current.get(ids[i]) ?? defaults[i];
      if (f) p.setStretchFactor(f);
    });
  }, [fitHeight, heightTop, heightBottom, paneIds, showEquity]);

  // Pane legends follow the pane boundaries (resize, dragged dividers).
  const measureFrameRef = useRef(0);
  const measurePanes = useCallback(() => {
    cancelAnimationFrame(measureFrameRef.current);
    measureFrameRef.current = requestAnimationFrame(() => {
      const chart = chartRef.current;
      const host = containerRef.current;
      if (!chart || !host) return;
      const origin = host.getBoundingClientRect().top;
      let tops: number[];
      try {
        tops = chart.panes().slice(1).map((p) => {
          const el = p.getHTMLElement();
          return el ? Math.round(el.getBoundingClientRect().top - origin) : 0;
        });
      } catch { return; }
      setPaneTops((prev) => (prev.length === tops.length && prev.every((v, i) => v === tops[i]) ? prev : tops));
    });
  }, []);

  // ── Create the chart ─────────────────────────────────────
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const theme = chartTheme();
    seriesMapRef.current.clear();

    const chart = createChart(el, {
      autoSize: true,
      localization: { locale: lang },
      layout: theme.layout,
      grid: theme.grid,
      crosshair: { mode: 1, ...theme.crosshair },
      rightPriceScale: { borderColor: theme.border },
      timeScale: { borderColor: theme.border, timeVisible: true, secondsVisible: mode === "paper", minBarSpacing: 0.05 },
    });
    chartRef.current = chart;

    const useCandlestick = (bars != null && bars.length > 0) || streaming;
    const sortedBars = [...(bars ?? [])].sort((a, b) => a.time - b.time);
    barByTimeRef.current = new Map(sortedBars.map((b) => [b.time, b]));
    let applyMarkerLabels: ((spacing: number) => void) | null = null;

    if (useCandlestick) {
      const type = streaming ? chartTypeRef.current : chartType;
      const ps = addPrimarySeries(chart, type);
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
              const s = chart.addSeries(LineSeries, {
                color: kind === "sl" ? "rgba(215,92,117,0.55)" : "rgba(25,150,112,0.55)",
                lineWidth: 1, lineStyle: LineStyle.Dashed,
                priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false,
                autoscaleInfoProvider: () => null,
              });
              s.setData(lane as Parameters<typeof s.setData>[0]);
            }
          }
        }
        if (selected) {
          for (const level of selectedLevels(selected, sortedBars, intervalSeconds)) {
            const color = level.kind === "sl" ? "#d75c75" : level.kind === "tp" ? "#199670" : "#5b6b69";
            const s = chart.addSeries(LineSeries, {
              color, lineWidth: level.kind === "entry" ? 1 : 2,
              lineStyle: level.kind === "entry" ? LineStyle.Dotted : LineStyle.Dashed,
              priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false,
              title: tr(level.label),
              pointMarkersVisible: level.points.length === 1,
            });
            s.setData(level.points);
          }
        }
      }
    } else {
      const ls = chart.addSeries(LineSeries, { color: "#199670", lineWidth: 2, priceFormat: { type: "price", precision: 4, minMove: 0.0001 } });
      priceLineRef.current = ls;
      markersPluginRef.current = createSeriesMarkers(ls, []);
    }

    const overlayBars = streaming ? streamBarsRef.current : sortedBarsFor(bars);
    for (const overlay of priceOverlays) seriesMapRef.current.set(overlay.seriesId, addOverlaySeries(chart, overlay, overlayBars));
    indicatorPanes.forEach((pane, pi) => {
      for (const s of pane.series) seriesMapRef.current.set(s.seriesId, addPaneSeries(chart, s, pi + 1));
    });
    if (showEquity) {
      const eq = chart.addSeries(LineSeries, { color: theme.equity, lineWidth: 2, priceFormat: { type: "price", precision: 2, minMove: 0.01 } }, indicatorPanes.length + 1);
      equitySeriesRef.current = eq;
      if (equity && equity.length > 0) eq.setData([...equity].sort((a, b) => a.time - b.time).map((p) => ({ time: p.time as Time, value: p.value })));
    }
    applyStretch(chart, indicatorPanes);
    if (streaming && displays.length) refreshStreamDisplay();

    // ── Initial view ──────────────────────────────────────
    const width = el.clientWidth || 720;
    const count = Math.max(35, Math.min(150, Math.floor(width / 8)));
    const center = focusTime == null ? -1 : bars?.findIndex(b => b.time >= focusTime) ?? -1;
    if (visibleRange && appliedRangeKey.current !== visibleRange.key && bars?.length) {
      // An explicit range request (range preset) wins over the remembered viewport.
      appliedRangeKey.current = visibleRange.key;
      viewport.current = { from: visibleRange.from as Time, to: visibleRange.to as Time };
    }
    if (viewport.current && bars?.length) chart.timeScale().setVisibleRange(viewport.current);
    else {
      const end = center >= 0 ? center + Math.floor(count / 2) : (bars?.length ?? 0) + 4;
      chart.timeScale().setVisibleLogicalRange({ from: end - count, to: end });
    }

    // Remember the user's own pan/zoom (not programmatic range changes).
    let interactingUntil = 0;
    const noticeGesture = () => { interactingUntil = performance.now() + 350; };
    const noticeDrag = (event: PointerEvent) => { if (event.buttons) noticeGesture(); };
    el.addEventListener("wheel", noticeGesture, { capture: true, passive: true });
    el.addEventListener("pointermove", noticeDrag, true);
    el.addEventListener("touchmove", noticeGesture, { capture: true, passive: true });
    const observe = (r: IRange<Time> | null) => {
      if (r && performance.now() <= interactingUntil) {
        viewport.current = r;
        reportViewport.current?.(Number(r.from), Number(r.to));
      }
    };
    chart.timeScale().subscribeVisibleTimeRangeChange(observe);

    // Marker labels and the baseline's base level follow the visible candles.
    const onLogicalRange = (r: IRange<number> | null) => {
      if (!r) return;
      applyMarkerLabels?.(chart.timeScale().width() / Math.max(1, r.to - r.from));
      const ps = primaryRef.current;
      const type = streaming ? chartTypeRef.current : chartType;
      if (type === "baseline" && ps) {
        const list = streaming ? streamBarsRef.current : sortedBars;
        const first = list[Math.max(0, Math.min(list.length - 1, Math.ceil(r.from)))];
        if (first) ps.applyOptions({ baseValue: { type: "price", price: first.close } });
      }
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onLogicalRange);
    onLogicalRange(chart.timeScale().getVisibleLogicalRange());

    // ── Crosshair: candle readout and pane legend values ───
    const onCrosshair = (param: MouseEventParams<Time>) => {
      if (primaryRef.current) hover.current?.(param.time != null ? barByTimeRef.current.get(Number(param.time)) : undefined);
      const panes = panesRef.current;
      if (!panes.length) return;
      const values: Record<string, number> = {};
      if (param.time != null) {
        for (const pane of panes) for (const cfg of pane.series) {
          const data = streaming ? streamDisplayRef.current.get(cfg.seriesId) ?? cfg.data : cfg.data;
          const value = data?.find((p) => p.time === Number(param.time))?.value;
          if (value != null) values[cfg.seriesId] = value;
        }
      }
      setHoverValues(values);
    };
    chart.subscribeCrosshairMove(onCrosshair);

    // Pane legends follow resizes and dragged dividers.
    const ro = new ResizeObserver(measurePanes);
    ro.observe(el);
    const watchPanes = () => { ro.disconnect(); ro.observe(el); for (const p of chart.panes()) { const h = p.getHTMLElement(); if (h) ro.observe(h); } };
    watchPanes();
    watchRef.current = watchPanes;
    measurePanes();

    return () => {
      el.removeEventListener("wheel", noticeGesture, true);
      el.removeEventListener("pointermove", noticeDrag, true);
      el.removeEventListener("touchmove", noticeGesture, true);
      ro.disconnect();
      watchRef.current = null;
      cancelAnimationFrame(displayFrameRef.current);
      cancelAnimationFrame(measureFrameRef.current);
      rememberStretch(chart, paneIds(panesRef.current));
      markersPluginRef.current?.detach();
      markersPluginRef.current = null;
      try { chart.remove(); } catch { /* ignore */ }
      chartRef.current = null;
      primaryRef.current = null;
      priceLineRef.current = null;
      equitySeriesRef.current = null;
      seriesMapRef.current.clear();
    };
    // Streaming: the chart is long-lived (deps=[]); static: rebuilt when data or layout changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, streaming ? [] : [lang, tr, bars, intervalSeconds, equity, trades, mode, heightTop, heightBottom, fitHeight, priceOverlays, indicatorPanes, showEquity, activeRange?.from, activeRange?.to, visibleRange?.key, chartType, selectedTrade, showTradeLevels]);
  // Streaming: switching chart type swaps the price series in place.
  const shownTypeRef = useRef(chartType);
  useEffect(() => {
    if (!streaming || shownTypeRef.current === chartType) return;
    shownTypeRef.current = chartType;
    const chart = chartRef.current;
    const old = primaryRef.current;
    if (!chart || !old) return;
    markersPluginRef.current?.detach();
    try { chart.removeSeries(old); } catch { /* already removed */ }
    const ps = addPrimarySeries(chart, chartType);
    primaryRef.current = ps;
    const bars = streamBarsRef.current;
    if (bars.length) { ps.applyOptions({ priceFormat: priceFormatOf(bars) }); ps.setData(primaryData(bars, chartType)); }
    markersPluginRef.current = createSeriesMarkers(ps, shownStreamMarkers());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming, chartType]);

  // Streaming: the chart lives on, so a new set of overlays / panes is
  // rebuilt inside it (live appendIndicatorPoint calls then find them).
  const firstStreamLayout = useRef(true);
  const shownPanesRef = useRef(indicatorPanes);
  useEffect(() => {
    if (!streaming) return;
    if (firstStreamLayout.current) { firstStreamLayout.current = false; shownPanesRef.current = indicatorPanes; return; }
    const chart = chartRef.current;
    if (!chart) return;
    rememberStretch(chart, paneIds(shownPanesRef.current));
    for (const s of seriesMapRef.current.values()) { try { chart.removeSeries(s); } catch { /* removed */ } }
    seriesMapRef.current.clear();
    if (equitySeriesRef.current) { try { chart.removeSeries(equitySeriesRef.current); } catch { /* removed */ } equitySeriesRef.current = null; }
    for (let i = chart.panes().length - 1; i > 0; i--) { try { chart.removePane(i); } catch { /* removed */ } }
    for (const overlay of priceOverlays) seriesMapRef.current.set(overlay.seriesId, addOverlaySeries(chart, overlay, streamBarsRef.current));
    indicatorPanes.forEach((pane, pi) => {
      for (const s of pane.series) seriesMapRef.current.set(s.seriesId, addPaneSeries(chart, s, pi + 1));
    });
    if (showEquity) equitySeriesRef.current = chart.addSeries(LineSeries, { color: chartTheme().equity, lineWidth: 2 }, indicatorPanes.length + 1);
    applyStretch(chart, indicatorPanes);
    shownPanesRef.current = indicatorPanes;
    refreshStreamDisplay();
    requestAnimationFrame(() => { watchRef.current?.(); measurePanes(); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [streaming, priceOverlays, indicatorPanes]);

  useEffect(() => {
    chartRef.current?.applyOptions({ localization: { locale: lang } });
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
    markersPluginRef.current?.setMarkers(shownStreamMarkers());
    if (displaysRef.current.length) refreshStreamDisplay();
    return sorted;
  };

  useImperativeHandle(ref, () => ({
    appendEquity(point: EquityPoint) {
      equitySeriesRef.current?.update({ time: point.time as Time, value: point.value });
    },

    appendPrice(point: PricePoint) {
      priceLineRef.current?.update({ time: point.time as Time, value: point.value });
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
      if (displaysRef.current.length) refreshStreamDisplay();
    },

    initBars(bars: BarItem[]) {
      if (!primaryRef.current) return;
      const sorted = setStreamBars(bars);
      equitySeriesRef.current?.setData(sorted.map((b) => ({ time: b.time as Time })));
      try {
        chartRef.current?.timeScale().setVisibleLogicalRange({ from: sorted.length - Math.max(35, Math.floor((containerRef.current?.clientWidth ?? 720) / 8)), to: sorted.length + 4 });
      } catch { /* ignore */ }
    },

    replaceBars(bars: BarItem[]) {
      if (!primaryRef.current) return;
      setStreamBars(bars);
      chartRef.current?.timeScale().scrollToRealTime();
    },

    setMarkers(markers: ChartMarker[]) {
      const plugin = markersPluginRef.current;
      if (!plugin) return;
      const converted: SeriesMarker<Time>[] = markers
        .map((m) => ({ time: m.time as Time, position: m.position, shape: m.shape, text: tr(m.text ?? ""), color: m.color ?? "#94a3b8" }))
        .sort((a, b) => (a.time as number) - (b.time as number));
      streamMarkersRef.current = converted;
      plugin.setMarkers(shownStreamMarkers());
    },

    reset() {
      streamBarsRef.current = [];
      streamHaRef.current = [];
      streamMarkersRef.current = [];
      barByTimeRef.current = new Map();
      primaryRef.current?.setData([]);
      priceLineRef.current?.setData([]);
      equitySeriesRef.current?.setData([]);
      markersPluginRef.current?.setMarkers([]);
      for (const series of seriesMapRef.current.values()) { try { series.setData([]); } catch { /* ignore */ } }
    },

    appendIndicatorPoint(seriesId: string, point: { time: number; value: number }) {
      const series = seriesMapRef.current.get(seriesId);
      if (!series) return;
      try { (series as ISeriesApi<"Line">).update({ time: point.time as Time, value: point.value }); } catch { /* out of order */ }
    },

    setIndicatorData(seriesId: string, points: { time: number; value: number }[]) {
      const series = seriesMapRef.current.get(seriesId);
      if (!series) return;
      try { (series as ISeriesApi<"Line">).setData(points.map((p) => ({ time: p.time as Time, value: p.value }))); } catch { /* ignore */ }
    },
  }));

  // ── Render ─────────────────────────────────────────────
  // Streaming display panes: legend values come from the streamed bars.
  void streamTick;
  const legendPanes = streaming
    ? indicatorPanes.map((p) => ({ ...p, series: p.series.map((s) => ({ ...s, data: streamDisplayRef.current.get(s.seriesId) ?? s.data })) }))
    : indicatorPanes;
  const fixedHeight = heightTop + indicatorPanes.length * INDICATOR_PANE_FIXED_HEIGHT + (showEquity ? heightBottom : 0);

  return (
    <div className={`relative w-full ${fitHeight ? "h-full" : ""}`} style={fitHeight ? undefined : { height: fixedHeight }}>
      <div ref={containerRef} className="absolute inset-0" />
      {legendPanes.map((pane, i) => paneTops[i] != null && (
        <PaneLegend key={pane.paneId} top={paneTops[i]} pane={pane} values={hoverValues}
          onRemove={pane.removable && onRemoveDisplay ? () => onRemoveDisplay(pane.removable!) : undefined} />
      ))}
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

/** Name, parameters and series key for one indicator pane, at its top left. */
function PaneLegend({ top, pane, values, onRemove }: { top: number; pane: IndicatorPaneConfig; values: Record<string, number>; onRemove?: () => void }) {
  const tr = useUITranslation();
  return <div className="pointer-events-none absolute left-2 right-[76px] z-10 flex items-start gap-1" style={{ top: top + 4 }}>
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
