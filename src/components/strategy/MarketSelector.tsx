"use client";

import { useUITranslation } from "@/lib/i18n/I18nProvider";
import { useEffect, useState } from "react";
import { INSTRUMENT_MAP } from "@/lib/market-data/types";

export type MarketSelection = {
  mode: "single" | "multiple";
  exchange: string;
  instrument: string;
  /** undefined means all stored markets; [] is an explicit empty selection. */
  symbols?: string[];
};
export const DEFAULT_MARKET_SELECTION: MarketSelection = {
  mode: "single",
  exchange: "binance",
  instrument: "BTC-PERP",
};

export function MarketSelector({
  value,
  onChange,
  timeframe,
  disabled = false,
  allowModeChange = true,
  minBars = 120,
}: {
  value: MarketSelection;
  onChange: (value: MarketSelection) => void;
  timeframe: string;
  disabled?: boolean;
  allowModeChange?: boolean;
  minBars?: number;
}) {
  const tr = useUITranslation();
  const [series, setSeries] = useState<Array<{ symbol: string }>>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  useEffect(() => {
    if (value.mode !== "multiple") return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setSeries([]);
    const qs = new URLSearchParams({
      exchange: value.exchange,
      timeframe,
      minBars: String(minBars),
    });
    fetch(`/api/cross-market/universe?${qs}`, { signal: controller.signal })
      .then(async (r) => {
        const data = await r.json();
        if (!r.ok) throw new Error(data.error ?? "Could not load markets");
        setSeries(data.series);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [value.mode, value.exchange, timeframe, minBars]);
  const instruments = Object.keys(INSTRUMENT_MAP).filter(
    (id) => INSTRUMENT_MAP[id].exchange === value.exchange,
  );
  const symbols = Array.from(new Set([...series.map((s) => s.symbol), ...(value.symbols ?? [])]));
  return (
    <fieldset disabled={disabled} className="space-y-3 text-xs disabled:opacity-60">
      <legend className="mb-2 font-semibold text-ink-1">{tr("Trading markets")}</legend>
      {allowModeChange && (
        <div
          className="flex rounded-lg border border-line bg-surface-alt p-1"
          role="group"
          aria-label={tr("Market scope")}
        >
          {(["single", "multiple"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              aria-pressed={value.mode === mode}
              onClick={() => onChange({ ...value, mode })}
              className={`flex-1 rounded-md px-3 py-2 font-semibold ${value.mode === mode ? "bg-surface text-accent-ink shadow-sm" : "text-ink-2"}`}
            >
              {mode === "single" ? tr("Single market") : tr("Multiple markets")}
            </button>
          ))}
        </div>
      )}
      <label className="flex items-center justify-between gap-3 text-ink-2">
        {tr("Exchange")}
        <select
          aria-label={tr("Market exchange")}
          value={value.exchange}
          className="field-input"
          onChange={(e) => {
            const exchange = e.target.value;
            const instrument = Object.keys(INSTRUMENT_MAP).find(
              (id) => INSTRUMENT_MAP[id].exchange === exchange,
            )!;
            onChange({
              ...value,
              exchange,
              instrument,
              symbols: value.symbols === undefined ? undefined : [],
            });
          }}
        >
          {["binance", "bybit", "okx", "hyperliquid"].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      {value.mode === "single" ? (
        <label className="flex items-center justify-between gap-3 text-ink-2">
          {tr("Market")}
          <select
            aria-label={tr("Trading market")}
            className="field-input"
            value={value.instrument}
            onChange={(e) => onChange({ ...value, instrument: e.target.value })}
          >
            {instruments.map((id) => (
              <option key={id} value={id}>
                {INSTRUMENT_MAP[id].symbol}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <>
          <label className="flex items-center gap-2 text-ink-1">
            <input
              type="checkbox"
              checked={value.symbols === undefined}
              onChange={(e) => onChange({ ...value, symbols: e.target.checked ? undefined : [] })}
            />
            {tr("All stored markets")}
          </label>
          <p className="text-ink-2">
            {loading
              ? tr("Loading market coverage…")
              : tr("{count} markets with at least {min} bars at {interval}.", { count: series.length, min: minBars, interval: timeframe })}{" "}
            {value.symbols === undefined
              ? tr("The universe is resolved when you run.")
              : tr("{count} selected.", { count: value.symbols.length })}
          </p>
          {error && (
            <p role="alert" className="text-loss">
              {tr(error)}
            </p>
          )}
          {value.symbols !== undefined && (
            <>
              {value.symbols.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {value.symbols.slice(0, 12).map((symbol) => (
                    <span key={symbol} className="rounded bg-accent-bg px-2 py-1 text-accent-ink">
                      {symbol.split("/")[0]}
                    </span>
                  ))}
                  {value.symbols.length > 12 && (
                    <span className="text-ink-2">+{value.symbols.length - 12}</span>
                  )}
                </div>
              )}
              <input
                aria-label={tr("Search markets")}
                placeholder={tr("Search BTC, ETH, SOL…")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="field-input w-full"
              />
              <div className="max-h-40 overflow-y-auto rounded-md border border-line p-2 grid grid-cols-2 gap-2">
                {symbols
                  .filter((s) => s.toLowerCase().includes(search.toLowerCase()))
                  .map((symbol) => (
                    <label key={symbol} className="flex items-center gap-2 text-ink-2">
                      <input
                        type="checkbox"
                        checked={value.symbols!.includes(symbol)}
                        onChange={(e) =>
                          onChange({
                            ...value,
                            symbols: e.target.checked
                              ? [...value.symbols!, symbol]
                              : value.symbols!.filter((s) => s !== symbol),
                          })
                        }
                      />
                      {symbol.split(":")[0]}
                    </label>
                  ))}
                {!loading && !symbols.length && (
                  <p className="col-span-2 text-ink-2">
                    {tr("No stored markets for this exchange and timeframe.")}
                  </p>
                )}
              </div>
            </>
          )}
        </>
      )}
    </fieldset>
  );
}
