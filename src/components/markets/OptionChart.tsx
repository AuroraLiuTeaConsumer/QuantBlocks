"use client";

import { useEffect, useRef } from "react";
import { CandlestickSeries, ColorType, createChart, LineSeries, type IChartApi, type Time } from "lightweight-charts";
import { useLang } from "@/lib/i18n/I18nProvider";

export type OptionCandle = { time: number; open: number; high: number; low: number; close: number };

/**
 * Mark-price candles of one option (right scale, USDT premium) with recorded
 * implied volatility as a line on the left scale (percent).
 */
export function OptionChart({ candles, iv, height = 280 }: { candles: OptionCandle[]; iv: Array<{ time: number; value: number }>; height?: number }) {
  const { lang } = useLang();
  const ref = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const style = getComputedStyle(document.documentElement);
    const color = (token: string, fallback: string) => style.getPropertyValue(token).trim() || fallback;
    const chart = createChart(el, {
      localization: { locale: lang },
      width: el.clientWidth,
      height,
      layout: { background: { type: ColorType.Solid, color: color("--surface", "#ffffff") }, textColor: color("--text-2", "#2f3837"), fontFamily: "Inter, system-ui, sans-serif", fontSize: 11 },
      grid: { vertLines: { color: "rgba(0,0,0,0)" }, horzLines: { color: "#eef2f2" } },
      rightPriceScale: { borderColor: color("--border", "#e1e4ec") },
      leftPriceScale: { visible: iv.length > 0, borderColor: color("--border", "#e1e4ec") },
      timeScale: { borderColor: color("--border", "#e1e4ec"), timeVisible: true, secondsVisible: false },
      crosshair: { vertLine: { color: "#a8b0b0", labelBackgroundColor: "#2f3837" }, horzLine: { color: "#a8b0b0", labelBackgroundColor: "#2f3837" } },
    });
    chartRef.current = chart;
    const maxClose = Math.max(...candles.map((c) => c.close), 0);
    const precision = maxClose >= 100 ? 1 : maxClose >= 1 ? 3 : 4;
    const mark = chart.addSeries(CandlestickSeries, {
      upColor: "#199670", downColor: "#d75c75", borderVisible: false, wickUpColor: "#199670", wickDownColor: "#d75c75",
      priceFormat: { type: "price", precision, minMove: 1 / 10 ** precision },
    });
    mark.setData(candles.map((c) => ({ ...c, time: c.time as Time })));
    if (iv.length) {
      const line = chart.addSeries(LineSeries, {
        priceScaleId: "left", color: "#6a5acd", lineWidth: 1, title: "IV",
        priceFormat: { type: "custom", formatter: (v: number) => `${(v * 100).toFixed(1)}%` },
        lastValueVisible: true, priceLineVisible: false,
      });
      line.setData(iv.map((p) => ({ time: p.time as Time, value: p.value })));
    }
    chart.timeScale().fitContent();
    const resize = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth }));
    resize.observe(el);
    return () => { resize.disconnect(); chart.remove(); chartRef.current = null; };
  }, [candles, iv, height, lang]);

  return <div ref={ref} className="w-full" style={{ height }} />;
}
