"use client";

/**
 * Hyperliquid-style market picker for single-market strategies: every Binance
 * USD-M perpetual, searchable, sorted by 24h volume, with price and change.
 * Markets that are not trading (delisting, not open yet) are shown but
 * cannot be picked, with the exchange status as the reason.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";

export type PickerMarket = {
  instrument: string;
  symbol: string;
  base: string;
  status: string;
  tradable: boolean;
  tradfi: boolean;
  lastPrice: number | null;
  changePct: number | null;
  quoteVolume: number | null;
};

type Filter = "all" | "crypto" | "tradfi";

let cached: { at: number; markets: PickerMarket[] } | null = null;
let inflight: Promise<PickerMarket[]> | null = null;

/** Load (or reuse) the market list; called when the strategy menu opens so the picker is instant. */
export function prefetchMarkets(): Promise<PickerMarket[]> {
  if (cached && Date.now() - cached.at < 60_000) return Promise.resolve(cached.markets);
  inflight ??= fetch("/api/markets/binance-futures")
    .then(async (r) => {
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
      cached = { at: Date.now(), markets: d.markets };
      return d.markets as PickerMarket[];
    })
    .finally(() => { inflight = null; });
  return inflight;
}

function fmtPrice(v: number | null) {
  if (v == null) return "—";
  const digits = v >= 1000 ? 1 : v >= 1 ? 3 : v >= 0.01 ? 5 : 7;
  return v.toLocaleString("en-US", { minimumFractionDigits: Math.min(digits, 2), maximumFractionDigits: digits });
}
function fmtVol(v: number | null) {
  if (v == null) return "—";
  if (v >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (v >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `$${(v / 1e3).toFixed(0)}K`;
  return `$${v.toFixed(0)}`;
}

export function MarketPicker({
  current,
  onPick,
  onClose,
  busy,
  message,
  fixedQty,
}: {
  current: string;
  onPick: (instrument: string) => void;
  onClose: () => void;
  /** Text shown while a switch is in progress (disables the list). */
  busy?: string | null;
  /** Error from the last attempt. */
  message?: string | null;
  /** Fixed order sizes in coin units. Their dollar size changes with the market, so the picker shows it. */
  fixedQty?: number[];
}) {
  const tr = useUITranslation();
  const [markets, setMarkets] = useState<PickerMarket[] | null>(cached && Date.now() - cached.at < 60_000 ? cached.markets : null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    if (markets) return;
    prefetchMarkets()
      .then(setMarkets)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [markets]);

  const rows = useMemo(() => {
    const q = query.trim().toUpperCase().replace(/[-/ ]?(PERP|USDT)$/, "");
    return (markets ?? []).filter((m) =>
      (filter === "all" || (filter === "tradfi") === m.tradfi) &&
      (!q || m.base.includes(q)),
    ).sort((a, b) => {
      // Exact ticker match first, then tradable, then volume.
      if (q) {
        const ea = a.base === q ? 1 : 0, eb = b.base === q ? 1 : 0;
        if (ea !== eb) return eb - ea;
      }
      if (a.tradable !== b.tradable) return a.tradable ? -1 : 1;
      return (b.quoteVolume ?? -1) - (a.quoteVolume ?? -1);
    });
  }, [markets, query, filter]);

  useEffect(() => { setActive(0); }, [query, filter]);
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-row="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  // Fixed sizes are in coin units: 0.1 BTC and 0.1 SOL are very different
  // orders. Show what the size means on the highlighted market.
  const sizing = useMemo(() => {
    const target = rows[active];
    const from = markets?.find((m) => m.instrument === current);
    if (!fixedQty?.length || !target || target.instrument === current || target.lastPrice == null) return null;
    const usd = (q: number, p: number | null | undefined) => (p == null ? "?" : `$${(q * p).toLocaleString("en-US", { maximumFractionDigits: q * p >= 100 ? 0 : 2 })}`);
    const q = fixedQty[0];
    return tr("Fixed size {q} {to} is about {toUsd} per order (now {q} {from}, about {fromUsd}). Review sizing after switching.", {
      q, to: target.base, toUsd: usd(q, target.lastPrice), from: from?.base ?? current, fromUsd: usd(q, from?.lastPrice),
    });
  }, [rows, active, markets, current, fixedQty, tr]);

  const pick = (m: PickerMarket | undefined) => {
    if (!m || !m.tradable || busy || m.instrument === current) return;
    onPick(m.instrument);
  };

  return (
    <div
      role="dialog"
      aria-label={tr("Change market")}
      className="flex w-[560px] max-w-[calc(100vw-16px)] flex-col overflow-hidden rounded-lg border border-line bg-surface text-[12.5px] shadow-[0_12px_32px_rgba(4,6,12,0.16)]"
      onKeyDown={(e) => {
        if (e.key === "Escape") { e.stopPropagation(); onClose(); }
        else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, rows.length - 1)); }
        else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
        else if (e.key === "Enter") { e.preventDefault(); pick(rows[active]); }
      }}
    >
      <div className="flex items-center gap-2 border-b border-line-hair p-2.5">
        <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-line-strong px-2.5 text-ink-3">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="7" cy="7" r="5" /><path d="M11 11l3.5 3.5" /></svg>
          <input ref={inputRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr("Search Binance futures")} aria-label={tr("Search markets")}
            className="min-w-0 flex-1 bg-transparent text-ink-1 outline-none placeholder:text-ink-3" disabled={!!busy} />
        </label>
        <div role="group" aria-label={tr("Market type")} className="flex rounded-lg bg-surface-alt p-[3px]">
          {([["all", "All"], ["crypto", "Crypto"], ["tradfi", "TradFi"]] as const).map(([id, l]) => (
            <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
              className={`h-[26px] rounded-[6px] px-2 text-[12px] sm:px-2.5 ${filter === id ? "bg-surface text-ink-1 shadow-[0_1px_2px_rgba(4,6,12,0.08)]" : "text-ink-2"}`}>
              {tr(l)}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-[1fr_84px_64px] sm:grid-cols-[1fr_110px_80px_90px] gap-2 border-b border-line-hair px-3 py-1.5 text-[11.5px] text-ink-3">
        <span>{tr("Market")}</span><span className="text-right">{tr("Last price")}</span><span className="text-right">{tr("24h change")}</span><span className="hidden text-right sm:block">{tr("24h volume")}</span>
      </div>
      <div ref={listRef} className="max-h-[360px] min-h-[120px] overflow-y-auto">
        {error ? (
          <div className="p-3 text-loss">{tr(error)}</div>
        ) : !markets ? (
          <div className="p-3 text-ink-3">{tr("Loading Binance futures…")}</div>
        ) : rows.length === 0 ? (
          <div className="p-3 text-ink-3">
            {/^[A-Z0-9]+-\d{6}-[\d.]+-[CP]$/i.test(query.trim())
              ? tr("{q} is an option. Options can be browsed on Markets → Options but can't be used in strategies.", { q: query.trim().toUpperCase() })
              : tr("No Binance USD-M perpetual matches “{q}”.", { q: query })}
          </div>
        ) : (
          rows.slice(0, 300).map((m, i) => {
            const isCurrent = m.instrument === current;
            const up = (m.changePct ?? 0) >= 0;
            return (
              <button
                key={m.instrument}
                type="button"
                data-row={i}
                disabled={!m.tradable || !!busy}
                title={!m.tradable ? tr("Not trading on Binance (status {s})", { s: tr(m.status.toLowerCase().replaceAll("_", " ")) }) : undefined}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(m)}
                className={`grid w-full grid-cols-[1fr_84px_64px] sm:grid-cols-[1fr_110px_80px_90px] items-center gap-2 px-3 py-[7px] text-left disabled:cursor-not-allowed ${i === active ? "bg-surface-alt" : ""} ${!m.tradable ? "opacity-50" : ""}`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="min-w-0 truncate text-ink-1">{m.base}-USDT</span>
                  {m.tradfi && <span className="shrink-0 rounded bg-[var(--secondary)] px-1 text-[10.5px] text-ink-2">{tr("TradFi")}</span>}
                  {!m.tradable && <span className="shrink-0 rounded bg-loss-bg px-1 text-[10.5px] text-loss-ink">{tr(m.status.toLowerCase().replaceAll("_", " "))}</span>}
                  {isCurrent && <span className="shrink-0 text-[11px] text-accent-ink">{tr("current")}</span>}
                </span>
                <span className="text-right tabular-nums text-ink-1">{fmtPrice(m.lastPrice)}</span>
                <span className="text-right tabular-nums" style={{ color: m.changePct == null ? "var(--text-3)" : up ? "var(--green)" : "var(--red)" }}>
                  {m.changePct == null ? "—" : `${up ? "+" : ""}${m.changePct.toFixed(2)}%`}
                </span>
                <span className="hidden text-right tabular-nums text-ink-2 sm:block">{fmtVol(m.quoteVolume)}</span>
              </button>
            );
          })
        )}
      </div>
      <div className="flex min-h-[34px] items-center justify-between gap-3 border-t border-line-hair px-3 py-1.5 text-[11.5px]">
        {busy ? (
          <span className="flex items-center gap-1.5 text-sage-ink"><span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--sage-ink)]" />{busy}</span>
        ) : message ? (
          <span role="alert" className="text-loss">{tr(message)}</span>
        ) : sizing ? (
          <span className="text-warn">{sizing}</span>
        ) : (
          <span className="text-ink-3">{tr("Binance USD-M perpetuals · switching keeps your rules; run a new backtest after.")}</span>
        )}
        <span className="shrink-0 text-ink-3">↑↓ ↵ · Esc</span>
      </div>
    </div>
  );
}
