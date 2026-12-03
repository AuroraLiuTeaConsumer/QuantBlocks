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
type Chunk = { bars: BarItem[]; indicators?: IndicatorsResponse | null };
const SIZE = 1000;

export function HistoryChart({
  strategyId,
  tf,
  start,
  end,
  location,
  trades,
  active,
  seed,
  onLastBar,
  onHoverBar,
}: {
  strategyId: string;
  tf: string;
  start?: string | null;
  end?: string | null;
  location?: TradeLocation | null;
  trades: ChartTrade[];
  active: Set<string>;
  seed?: Chunk;
  onHoverBar?: (bar?: BarItem) => void;
  onLastBar?: (bar: BarItem | undefined) => void;
}) {
  const tr = useUITranslation();
  const step = (isTimeframe(tf) ? TIMEFRAME_MS[tf] : 3600000) / 1000;
  const floor = (n: number) => Math.floor(n / step) * step;
  const lower = start ? floor(Date.parse(start) / 1000) : 0;
  const upper = floor(end ? Date.parse(end) / 1000 : Date.now() / 1000);
  const focus = location ? floor(Date.parse(location.time) / 1000) : undefined;
  const [chunks, setChunks] = useState<Chunk[]>([]);
  const pendingRange = useRef<[number, number] | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const bounds = useRef<{ first: number; last: number } | null>(null);
  const controller = useRef<AbortController | null>(null);
  const initial = seed && !location ? seed : undefined;
  const data = useMemo(
    () =>
      [...chunks, ...(initial ? [initial] : [])].sort(
        (a, b) => (a.bars[0]?.time ?? 0) - (b.bars[0]?.time ?? 0),
      ),
    [chunks, initial],
  );
  const bars = useMemo(() => data.flatMap((c) => c.bars), [data]);
  const series = useMemo(() => {
    const sets = data.map((c) => deriveChartProps(c.indicators ?? null, active));
    const last = sets.find((s) => s.priceOverlays.length || s.indicatorPanes.length);
    return {
      priceOverlays: (last?.priceOverlays ?? []).map((o) => ({
        ...o,
        data: sets.flatMap(
          (s) => s.priceOverlays.find((x) => x.seriesId === o.seriesId)?.data ?? [],
        ),
      })),
      indicatorPanes: (last?.indicatorPanes ?? []).map((p) => ({
        ...p,
        series: p.series.map((o) => ({
          ...o,
          data: sets.flatMap(
            (s) =>
              s.indicatorPanes
                .find((x) => x.paneId === p.paneId)
                ?.series.find((x) => x.seriesId === o.seriesId)?.data ?? [],
          ),
        })),
      })),
    };
  }, [data, active]);

  const load = async (first: number, last: number) => {
    if (controller.current || first > last) return;
    pendingRange.current = [first, last];
    const abort = new AbortController();
    controller.current = abort;
    setBusy(true);
    setError(false);
    const from = new Date(first * 1000).toISOString(),
      to = new Date((last + step) * 1000).toISOString();
    try {
      const read = async (url: string) => {
        const res = await fetch(url, { signal: abort.signal });
        if (!res.ok) throw Error(String(res.status));
        return res.json();
      };
      let chunk: Chunk;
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
        chunk = {
          bars: res.candles.map((c: BarItem & { openTime: string }) => ({
            ...c,
            time: Date.parse(c.openTime) / 1000,
          })),
        };
      } else {
        const q = new URLSearchParams({ timeframe: tf, start: from, end: to, limit: String(SIZE) });
        const path = "/api/strategies/" + strategyId;
        const [bars, indicators] = await Promise.all([
          read(path + "/bars?" + q),
          read(path + "/indicators?" + q).catch(() => null),
        ]);
        chunk = { bars, indicators };
      }
      if (abort.signal.aborted) return;
      bounds.current = {
        first: Math.min(first, bounds.current?.first ?? first),
        last: Math.max(last, bounds.current?.last ?? last),
      };
      pendingRange.current = null;
      setChunks((prev) => [...prev, chunk]);
    } catch {
      if (!abort.signal.aborted) setError(true);
    } finally {
      if (!abort.signal.aborted) {
        controller.current = null;
        setBusy(false);
      }
    }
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
  useEffect(() => {
    onLastBar?.(bars.at(-1));
  }, [bars, onLastBar]);
  const atEdge = (from: number, to: number) => {
    const b = bounds.current;
    if (!b || controller.current || error) return;
    if (from <= b.first + step * 30 && b.first > lower)
      void load(Math.max(lower, b.first - SIZE * step), b.first - step);
    else if (to >= b.last - step * 30 && b.last < upper)
      void load(b.last + step, Math.min(upper, b.last + SIZE * step));
  };
  const missing = focus != null && !bars.some((b) => b.time === focus);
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
          {...series}
        />
      )}
      {(busy || error || (!busy && (!bars.length || missing))) && (
        <div
          role="status"
          className="absolute bottom-8 left-3 rounded bg-surface px-2 py-1 text-xs text-ink-2"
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
