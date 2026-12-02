"use client";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { useEffect, useMemo, useState } from "react";
import { MultiPaneChart, type BarItem, type PaneSeriesConfig } from "./MultiPaneChart";
import type { IndicatorSeriesGroup } from "@/app/api/strategies/[id]/indicators/route";
import { indicatorRegistry } from "@/lib/indicators/registry";
import type { CustomIndicator } from "@/lib/indicators/custom-schema";
type Data = {
  bars: BarItem[];
  symbols: string[];
  symbol: string;
  timeframe: string;
  source: string;
  indicators: IndicatorSeriesGroup[];
  warnings: string[];
};
export function ResearchChart({
  strategyId,
  universe,
  indicators,
}: {
  strategyId: string;
  universe?: unknown;
  indicators: CustomIndicator[];
}) {
  const tr = useUITranslation();
  const [symbol, setSymbol] = useState("");
  const [builtins, setBuiltins] = useState(["sma", "rsi"]);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const config = JSON.stringify({
    universe,
    customIndicators: indicators,
    builtins,
    symbol: symbol || undefined,
  });
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setData(null);
    fetch(`/api/strategies/${strategyId}/research-chart`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: config,
      signal: controller.signal,
    })
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error);
        setData(d);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [strategyId, config, refresh]);
  const plots = useMemo(() => {
    const overlays: PaneSeriesConfig[] = [];
    const panes = [];
    for (const g of data?.indicators ?? []) {
      const series = g.fields.map((f) => ({
        seriesId: f.seriesId,
        label: `${g.name} · ${f.label}`,
        type: f.seriesType,
        color: f.color,
        data: f.values.flatMap((v, i) =>
          v === null ? [] : [{ time: data!.bars[i].time, value: v }],
        ),
      }));
      if (g.pane === "overlay") overlays.push(...series);
      else panes.push({ paneId: g.nodeId, series });
    }
    return { overlays, panes };
  }, [data]);
  return (
    <section className="rounded-lg border border-line bg-surface p-3">
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <h2 className="text-sm font-semibold">{tr("Market & indicators")}</h2>
        {data && (
          <select
            aria-label={tr("Chart market")}
            className="field-input"
            value={data.symbol}
            onChange={(e) => setSymbol(e.target.value)}
          >
            {data.symbols.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        )}
        <button className="text-xs text-accent-ink" onClick={() => setRefresh((v) => v + 1)}>
          {tr("Refresh chart")}
        </button>
      </div>
      <details className="mb-3 text-xs">
        <summary>{tr("Chart indicators ({count})", { count: builtins.length + indicators.length })}</summary>
        <div className="mt-2 flex flex-wrap gap-3">
          {indicatorRegistry.getAll().map((d) => (
            <label key={d.id}>
              <input
                type="checkbox"
                checked={builtins.includes(d.id)}
                onChange={(e) =>
                  setBuiltins((v) =>
                    e.target.checked ? [...v, d.id].slice(0, 12) : v.filter((id) => id !== d.id),
                  )
                }
              />{" "}
              {tr(d.name)}
            </label>
          ))}
        </div>
        <p className="mt-2 text-ink-3">
          {tr("Built-ins use their default parameters. Attached custom indicators appear automatically.")}
        </p>
      </details>
      {loading && <p className="text-xs text-ink-3">{tr("Loading market and indicator series…")}</p>}
      {error && (
        <p role="alert" className="text-xs text-loss">
          {tr(error)}
        </p>
      )}
      {data && (
        <>
          <p className="mb-2 text-xs text-ink-3">
            {data.symbol} · {data.timeframe} · {tr(data.source)}
          </p>
          <div
            className="mb-2 flex flex-wrap gap-x-4 gap-y-1 text-xs"
            aria-label={tr("Indicator legend")}
          >
            {data.indicators.flatMap((group) =>
              group.fields.map((field) => (
                <span key={field.seriesId} style={{ color: field.color }}>
                  {indicatorRegistry.get(group.indicatorId) ? tr(group.name) : group.name} · {indicatorRegistry.get(group.indicatorId) ? tr(field.label) : field.label}
                </span>
              )),
            )}
          </div>
          {data.warnings.map((w) => (
            <p role="alert" key={w} className="text-xs text-loss">
              {tr(w)}
            </p>
          ))}
          {data.bars.length ? (
            <MultiPaneChart
              key={data.symbol + config}
              mode="backtest"
              bars={data.bars}
              heightTop={300}
              heightBottom={0}
              priceOverlays={plots.overlays}
              indicatorPanes={plots.panes}
            />
          ) : (
            <p className="text-xs">{tr("No stored candles for this market.")}</p>
          )}
        </>
      )}
    </section>
  );
}
