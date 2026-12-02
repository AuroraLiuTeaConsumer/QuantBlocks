"use client";

import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import { useEffect, useRef } from "react";
import {
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Time,
  ColorType,
  LineSeries,
  PriceScaleMode,
} from "lightweight-charts";

export type CurvePoint = { time: string; value: number };

function toUTCTimestamp(iso: string): Time {
  return Math.floor(new Date(iso).getTime() / 1000) as unknown as Time;
}

/**
 * Strategy equity against the equal-weight universe, both rebased to 100.
 *
 * Two lines rather than one, because the headline number for a market-neutral
 * strategy means little on its own: a book that returns 40% while the universe
 * returns 300% was a bad way to own crypto, and one that returns 40% while the
 * universe loses 76% is a different claim entirely. Rebasing both to 100 makes
 * the comparison readable regardless of starting capital.
 */
export function CrossMarketEquityChart({
  equityCurve,
  benchmarkCurve,
  height = 320,
  normalize = true,
}: {
  equityCurve: CurvePoint[];
  benchmarkCurve: CurvePoint[];
  height?: number;
  normalize?: boolean;
}) {
  const { lang } = useLang();
  const tr = useUITranslation();
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const strategyRef = useRef<ISeriesApi<"Line"> | null>(null);
  const benchmarkRef = useRef<ISeriesApi<"Line"> | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;

    const style = getComputedStyle(document.documentElement);
    const color = (token: string, fallback: string) => style.getPropertyValue(token).trim() || fallback;
    const chart = createChart(containerRef.current, {
      localization: { locale: lang },
      layout: {
        background: { type: ColorType.Solid, color: color("--surface", "#ffffff") },
        textColor: color("--text-2", "#2f3837"),
        fontFamily: "Inter, system-ui, sans-serif",
        fontSize: 12,
      },
      grid: {
        vertLines: { color: "rgba(0,0,0,0)" },
        horzLines: { color: "#eef2f2" },
      },
      crosshair: {
        vertLine: { color: "#a8b0b0", labelBackgroundColor: "#2f3837" },
        horzLine: { color: "#a8b0b0", labelBackgroundColor: "#2f3837" },
      },
      rightPriceScale: {
        borderColor: color("--border", "#e1e4ec"),
        // Logarithmic, because the universe index can move an order of
        // magnitude over a few years while a market-neutral book moves tens of
        // percent. On a linear scale the strategy is a flat line along the
        // bottom and the comparison is unreadable.
        mode: normalize ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
      },
      timeScale: { borderColor: color("--border", "#e1e4ec"), timeVisible: false, secondsVisible: false },
      width: containerRef.current.clientWidth,
      height,
    });

    chartRef.current = chart;
    strategyRef.current = chart.addSeries(LineSeries, {
      color: "#22a293",
      lineWidth: 2,
      title: tr("Strategy"),
      priceFormat: { type: "price", precision: 1, minMove: 0.1 },
    });
    benchmarkRef.current = chart.addSeries(LineSeries, {
      color: "#a8b0b0",
      lineStyle: 2,
      lineWidth: 1,
      title: tr("Universe (EW)"),
      priceFormat: { type: "price", precision: 1, minMove: 0.1 },
    });

    const onResize = () => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    };
    window.addEventListener("resize", onResize);

    return () => {
      window.removeEventListener("resize", onResize);
      chart.remove();
      chartRef.current = null;
      strategyRef.current = null;
      benchmarkRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [normalize, lang, tr]);

  // Resize in place: recreating the chart would drop the series data.
  useEffect(() => {
    chartRef.current?.applyOptions({ height });
  }, [height]);

  useEffect(() => {
    const strategy = strategyRef.current;
    const benchmark = benchmarkRef.current;
    if (!strategy || !benchmark) return;

    strategy.setData(rebase(equityCurve, normalize));
    benchmark.setData(rebase(benchmarkCurve));
    chartRef.current?.timeScale().fitContent();
  }, [equityCurve, benchmarkCurve, normalize, lang]);

  return (
    <div className="relative">
      <div ref={containerRef} className="w-full" />
      <div className="mt-2 flex items-center gap-4 text-[11px] text-ink-3">
        <span className="flex items-center gap-1.5">
          <span className="inline-block h-[2px] w-4 bg-[#22a293]" />
          {tr("Strategy")}
        </span>
        {benchmarkCurve.length > 0 && <span className="flex items-center gap-1.5">
          <span className="inline-block h-[1px] w-4 bg-[#a8b0b0]" />
          {tr("Equal-weight universe")}
        </span>}
        <span>{normalize ? tr("indexed to 100") : tr("equity in USD")}</span>
      </div>
    </div>
  );
}

/**
 * Rebase a curve to 100 at its first point.
 *
 * Duplicate timestamps are dropped and non-finite values skipped: the chart
 * library rejects an unsorted or non-monotonic series outright, which would
 * blank the whole panel rather than skip one bad point.
 */
function rebase(points: CurvePoint[], normalize = true): Array<{ time: Time; value: number }> {
  if (points.length === 0) return [];
  const base = points.find((p) => Number.isFinite(p.value) && p.value !== 0)?.value;
  if (base == null) return [];

  const out: Array<{ time: Time; value: number }> = [];
  let lastTime: number | null = null;

  for (const p of points) {
    // Non-positive values have no place on a log scale, and an equity curve
    // only reaches one if the account was wiped out — which the engine stops
    // on and reports separately.
    if (!Number.isFinite(p.value) || (normalize && p.value <= 0)) continue;
    const t = Math.floor(new Date(p.time).getTime() / 1000);
    if (!Number.isFinite(t)) continue;
    if (lastTime != null && t <= lastTime) continue;
    lastTime = t;
    out.push({ time: toUTCTimestamp(p.time), value: normalize ? (p.value / base) * 100 : p.value });
  }

  return out;
}
