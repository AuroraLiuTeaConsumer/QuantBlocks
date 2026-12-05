"use client";

/**
 * Binance options: underlying → expiry → strike chain (calls | strike | puts),
 * with a contract panel showing mark, IV, greeks and a mark-price chart.
 * Browse-only: options cannot be traded or backtested in QuantBlocks yet,
 * and the page says so.
 */

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import type { ChainRow, ChainSide, OptionUnderlying } from "@/lib/market-data/binance-options";
import type { OptionCandle } from "./OptionChart";

const OptionChart = dynamic(() => import("./OptionChart").then((m) => m.OptionChart), { ssr: false });

type Overview = {
  underlyings: OptionUnderlying[];
  chain: { underlying: string; base: string; expiry: number; index: number | null; rows: ChainRow[] };
  record: { available: boolean; lastRunAt: string | null; lastRunError: string | null; recordingSince: string | null };
  asOf: string;
};
type Detail = {
  symbol: string;
  source: "binance" | "recorded";
  candles: OptionCandle[];
  iv: Array<{ time: number; value: number }>;
  contract: { underlying: string; base: string; side: "CALL" | "PUT"; strike: number; expiry: number; status: string; unit?: number; minQty?: number; settlementPrice?: number | null; settlementResult?: string | null };
  live: null | { markPrice?: number; markIV?: number | null; bidIV?: number | null; askIV?: number | null; delta?: number | null; gamma?: number | null; theta?: number | null; vega?: number | null; bid?: number | null; ask?: number | null; last?: number | null; volume?: number | null };
};

const INTERVALS = ["15m", "1h", "4h", "1d"] as const;

function premium(v: number | null | undefined) {
  if (v == null) return "—";
  const d = v >= 1000 ? 1 : v >= 10 ? 2 : v >= 1 ? 3 : 4;
  return v.toLocaleString("en-US", { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d });
}
const pct = (v: number | null | undefined) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
const fixed = (v: number | null | undefined, d: number) => (v == null ? "—" : v.toFixed(d));
/** Greeks span many magnitudes (BTC theta −800, DOGE theta −0.0004): keep 3 significant digits. */
const greek = (v: number | null | undefined) => (v == null ? "—" : v === 0 ? "0" : Math.abs(v) >= 100 ? v.toFixed(1) : Number(v.toPrecision(3)).toString());
const compact = (v: number | null | undefined) => (v == null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(1)}K` : v.toFixed(v >= 10 ? 0 : 2));
function untilExpiry(ms: number, now: number, tr: ReturnType<typeof useUITranslation>) {
  const h = (ms - now) / 3_600_000;
  if (h <= 0) return tr("expired");
  if (h < 24) return tr("{count}h", { count: Math.max(1, Math.round(h)) });
  return tr("{count}d", { count: Math.round(h / 24) });
}
function expiryLabel(ms: number, lang: string) {
  return new Date(ms).toLocaleDateString(lang, { month: "short", day: "numeric", timeZone: "UTC" });
}
function hm(iso: string) {
  return new Date(iso).toISOString().slice(5, 16).replace("T", " ");
}

export function OptionsView() {
  const { lang } = useLang();
  const tr = useUITranslation();
  const [underlying, setUnderlying] = useState<string | null>(null);
  const [expiry, setExpiry] = useState<number | null>(null);
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const tableRef = useRef<HTMLDivElement>(null);
  const scrolledFor = useRef<string | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    const q = new URLSearchParams();
    if (underlying) q.set("underlying", underlying);
    if (expiry) q.set("expiry", String(expiry));
    try {
      const res = await fetch(`/api/markets/binance-options?${q}`, { signal });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
      setData(body);
      setError(null);
      setNow(Date.now());
    } catch (e) {
      if (!signal?.aborted) setError(e instanceof Error ? e.message : String(e));
    }
  }, [underlying, expiry]);

  useEffect(() => {
    const abort = new AbortController();
    void load(abort.signal);
    const id = setInterval(() => { if (document.visibilityState === "visible") void load(); }, 15_000);
    return () => { abort.abort(); clearInterval(id); };
  }, [load]);

  const chain = data?.chain;
  const rows = chain?.rows ?? [];
  const index = chain?.index ?? null;
  const atIndex = useMemo(() => (index == null ? -1 : rows.findIndex((r) => r.strike >= index)), [rows, index]);

  // Default selection: the call nearest the money; keep the user's pick otherwise.
  useEffect(() => {
    if (!rows.length) return;
    if (selected && rows.some((r) => r.call?.symbol === selected || r.put?.symbol === selected)) return;
    const near = rows[Math.max(0, atIndex)] ?? rows[0];
    setSelected(near.call?.symbol ?? near.put?.symbol ?? null);
  }, [rows, atIndex, selected]);

  // Scroll the at-the-money row into view once per chain.
  useEffect(() => {
    const key = chain ? `${chain.underlying}:${chain.expiry}` : null;
    if (!key || scrolledFor.current === key || atIndex < 0) return;
    scrolledFor.current = key;
    tableRef.current?.querySelector<HTMLElement>("[data-index-row]")?.scrollIntoView({ block: "center" });
  }, [chain, atIndex]);

  const record = data?.record;
  const recordNote = !record ? null
    : !record.available ? { tone: "warn", text: tr("Option history is not being recorded: the options tables are missing (run npm run setup:timescale).") }
    : !record.recordingSince ? { tone: "warn", text: tr("Option history is not being recorded yet. Start npm run options:record — Binance deletes an option's data when it expires.") }
    : record.lastRunError ? { tone: "warn", text: tr("Recording since {since} UTC · last pass had errors: {err}", { since: hm(record.recordingSince), err: tr(record.lastRunError) }) }
    : { tone: "ok", text: tr("Recording since {since} UTC{last}", { since: hm(record.recordingSince), last: record.lastRunAt ? ` · ${tr("last pass")} ${hm(record.lastRunAt)}` : "" }) };

  const side = (s: ChainSide | null, kind: "call" | "put", itm: boolean) => {
    if (!s) return <td colSpan={4} className="text-center text-ink-3">—</td>;
    const active = selected === s.symbol;
    const cells = [
      <td key="oi" className="hidden px-2 text-ink-3 lg:table-cell">{compact(s.openInterest)}</td>,
      <td key="delta" className="hidden px-2 text-ink-2 md:table-cell">{fixed(s.delta, 2)}</td>,
      <td key="iv" className="px-2 text-ink-2">{pct(s.iv)}</td>,
      <td key="mark" className="px-2 text-ink-1">
        <span className="hidden text-[11px] text-ink-3 sm:inline">{premium(s.bid)} / </span>{premium(s.mark)}<span className="hidden text-[11px] text-ink-3 sm:inline"> / {premium(s.ask)}</span>
      </td>,
    ];
    return (
      <>
        {(kind === "call" ? cells : [...cells].reverse()).map((c, i) => (
          <c.type key={i} {...c.props}
            onClick={() => setSelected(s.symbol)}
            className={`${c.props.className} cursor-pointer py-[6px] text-right tabular-nums ${kind === "put" ? "!text-left" : ""} ${active ? "bg-[var(--accent-bg,#e6f5f2)]" : itm ? "bg-[#f7f9f9]" : ""}`} />
        ))}
      </>
    );
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={tr("Underlying")} className="flex flex-wrap gap-1 rounded-lg bg-surface-alt p-[3px]">
          {(data?.underlyings ?? []).map((u) => (
            <button key={u.underlying} type="button" aria-pressed={chain?.underlying === u.underlying}
              onClick={() => { setUnderlying(u.underlying); setExpiry(null); setSelected(null); }}
              className={`h-[28px] rounded-[6px] px-3 text-[12.5px] ${chain?.underlying === u.underlying ? "bg-surface text-ink-1 shadow-[0_1px_2px_rgba(4,6,12,0.08)]" : "text-ink-2"}`}>
              {u.base}
            </button>
          ))}
        </div>
        {index != null && <span className="text-[12.5px] text-ink-2">{tr("Index")} <span className="tabular-nums text-ink-1">{premium(index)}</span></span>}
        <span className="flex-1" />
        {recordNote && (
          <span className={`text-[11.5px] ${recordNote.tone === "warn" ? "text-warn" : "text-ink-3"}`}>{recordNote.text}</span>
        )}
      </div>

      <div role="group" aria-label={tr("Expiry")} style={{ scrollbarWidth: "none" }} className="flex gap-1.5 overflow-x-auto">
        {(data?.underlyings.find((u) => u.underlying === chain?.underlying)?.expiries ?? []).map((e) => (
          <button key={e.expiry} type="button" aria-pressed={chain?.expiry === e.expiry}
            onClick={() => { setExpiry(e.expiry); setSelected(null); }}
            className={`flex h-[30px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] ${chain?.expiry === e.expiry ? "border-[var(--accent-line)] text-ink-1" : "border-line-hair text-ink-2"}`}>
            {expiryLabel(e.expiry, lang)} <span className="text-[11px] text-ink-3">{untilExpiry(e.expiry, now, tr)}</span>
          </button>
        ))}
      </div>

      <p className="text-[11.5px] text-ink-3">
        {tr("Binance European options, USDT-settled. Prices are Binance's mark (model) price per contract. Browse only: strategies, backtests, paper and live trading support perpetual futures, not options.")}
      </p>

      {error && <p role="alert" className="rounded-lg bg-surface p-3 text-[12.5px] text-loss">{tr(error)}</p>}
      {!data && !error && <p className="rounded-lg bg-surface p-8 text-center text-[12.5px] text-ink-3">{tr("Loading Binance options…")}</p>}

      {data && (
        <div className="flex flex-wrap items-start gap-3">
          <section aria-label={tr("Option chain")} className="min-w-0 flex-[999_1_560px] overflow-hidden rounded-lg bg-surface">
            <div ref={tableRef} className="max-h-[620px] overflow-auto">
              <table className="w-full border-collapse text-[12.5px]">
                <thead className="sticky top-0 z-10 bg-surface text-[11.5px] text-ink-3">
                  <tr className="border-b border-line-hair">
                    <th colSpan={4} className="py-1.5 text-center font-normal text-[var(--green)]">{tr("Calls")}</th>
                    <th className="px-2 font-normal" />
                    <th colSpan={4} className="py-1.5 text-center font-normal text-[var(--red)]">{tr("Puts")}</th>
                  </tr>
                  <tr className="border-b border-line-hair">
                    <th className="hidden px-2 py-1 text-right font-normal lg:table-cell">{tr("OI")}</th>
                    <th className="hidden px-2 text-right font-normal md:table-cell">{tr("Delta")}</th>
                    <th className="px-2 text-right font-normal">{tr("IV")}</th>
                    <th className="px-2 text-right font-normal">{tr("Mark")}<span className="hidden sm:inline"> ({tr("bid / ask")})</span></th>
                    <th className="px-2 text-center font-normal">{tr("Strike")}</th>
                    <th className="px-2 text-left font-normal">{tr("Mark")}</th>
                    <th className="px-2 text-left font-normal">{tr("IV")}</th>
                    <th className="hidden px-2 text-left font-normal md:table-cell">{tr("Delta")}</th>
                    <th className="hidden px-2 text-left font-normal lg:table-cell">{tr("OI")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => (
                    <FragmentRow key={r.strike} indexRow={i === atIndex && index != null ? index : null}>
                      <tr className="border-b border-line-hair">
                        {side(r.call, "call", index != null && r.strike < index)}
                        <td className="bg-surface-alt px-2 text-center tabular-nums text-ink-1">{r.strike.toLocaleString("en-US")}</td>
                        {side(r.put, "put", index != null && r.strike > index)}
                      </tr>
                    </FragmentRow>
                  ))}
                </tbody>
              </table>
              {rows.length === 0 && <p className="p-6 text-center text-[12.5px] text-ink-3">{tr("No contracts for this expiry.")}</p>}
            </div>
          </section>
          <ContractPanel symbol={selected} now={now} />
        </div>
      )}
    </div>
  );
}

function FragmentRow({ indexRow, children }: { indexRow: number | null; children: React.ReactNode }) {
  const tr = useUITranslation();
  return (
    <>
      {indexRow != null && (
        <tr data-index-row aria-label={tr("Index price")}>
          <td colSpan={9} className="p-0">
            <div className="flex items-center gap-2 px-2 py-0.5 text-[11px] text-accent-ink">
              <span className="h-px flex-1 bg-[var(--accent-line)]" />
              {tr("Index")} {premium(indexRow)}
              <span className="h-px flex-1 bg-[var(--accent-line)]" />
            </div>
          </td>
        </tr>
      )}
      {children}
    </>
  );
}

function ContractPanel({ symbol, now }: { symbol: string | null; now: number }) {
  const tr = useUITranslation();
  const [interval, setIntervalId] = useState<(typeof INTERVALS)[number]>("1h");
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!symbol) return;
    const abort = new AbortController();
    setLoading(true);
    setError(null);
    fetch(`/api/markets/binance-options/candles?symbol=${encodeURIComponent(symbol)}&interval=${interval}`, { signal: abort.signal })
      .then(async (r) => {
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
        setDetail(body);
      })
      .catch((e) => { if (!abort.signal.aborted) { setError(e instanceof Error ? e.message : String(e)); setDetail(null); } })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [symbol, interval]);

  const c = detail?.contract;
  const live = detail?.live;
  return (
    <section aria-label={tr("Contract")} className="flex min-w-0 flex-[1_1_380px] flex-col gap-2.5 rounded-lg bg-surface p-3 text-[12.5px]">
      {!symbol ? <p className="text-ink-3">{tr("Pick a contract in the chain.")}</p> : (
        <>
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-[14px] text-ink-1">{symbol}</div>
              {c && (
                <div className="text-[11.5px] text-ink-3">
                  {c.base} {c.side === "CALL" ? tr("call") : tr("put")} · {tr("strike")} {c.strike.toLocaleString("en-US")} · {tr("expires")} {new Date(c.expiry).toISOString().slice(0, 16).replace("T", " ")} UTC ({untilExpiry(c.expiry, now, tr)})
                  {c.unit != null && ` · ${tr("1 contract = {n} {base}", { n: c.unit.toLocaleString("en-US"), base: c.base })}`}
                </div>
              )}
            </div>
            {c && <span className={`rounded px-1.5 py-0.5 text-[11px] ${c.side === "CALL" ? "bg-[var(--green-bg,#e7f6f0)] text-[var(--green)]" : "bg-loss-bg text-loss-ink"}`}>{tr(c.side)}</span>}
          </div>
          {live && (
            <div className="grid grid-cols-3 gap-2">
              <Stat label={tr("Mark")} value={premium(live.markPrice)} />
              <Stat label={tr("Bid / ask")} value={`${premium(live.bid)} / ${premium(live.ask)}`} />
              <Stat label={tr("Mark IV")} value={pct(live.markIV)} />
              <Stat label={tr("Delta")} value={greek(live.delta)} />
              <Stat label={tr("Gamma")} value={live.gamma == null ? "—" : live.gamma.toExponential(2)} />
              <Stat label={tr("Theta / day")} value={greek(live.theta)} />
              <Stat label={tr("Vega")} value={greek(live.vega)} />
              <Stat label={tr("Last trade")} value={premium(live.last)} />
              <Stat label={tr("24h volume")} value={live.volume == null ? "—" : `${live.volume} ${tr("contracts")}`} />
            </div>
          )}
          {c?.status === "EXPIRED" && (
            <p className="rounded bg-surface-alt px-2 py-1.5 text-ink-2">
              {tr("Expired. Binance no longer serves this contract; the chart is QuantBlocks' recording.")}
              {c.settlementPrice != null && ` ${tr("Settled at {p} ({r}).", { p: premium(c.settlementPrice), r: tr(c.settlementResult ?? "") })}`}
            </p>
          )}
          <div className="flex items-center gap-1">
            {INTERVALS.map((i) => (
              <button key={i} type="button" aria-pressed={interval === i} onClick={() => setIntervalId(i)}
                className={`h-[24px] rounded-[5px] px-[6px] ${interval === i ? "text-accent-line" : "text-ink-2"}`}>{i}</button>
            ))}
            <span className="flex-1" />
            {loading && <span className="text-[11.5px] text-ink-3">{tr("Loading…")}</span>}
          </div>
          {error ? (
            <p role="alert" className="rounded bg-loss-bg px-2 py-2 text-loss-ink">{tr(error)}</p>
          ) : detail && detail.candles.length ? (
            <OptionChart candles={detail.candles} iv={detail.iv} />
          ) : !loading && <p className="text-ink-3">{tr("No mark-price candles.")}</p>}
          {detail && (
            <p className="text-[11px] text-ink-3">
              {detail.source === "binance" ? tr("Candles: Binance mark price (model), not trades.") : tr("Candles: QuantBlocks' hourly recording of the mark price.")}
              {" "}{detail.iv.length ? tr("IV line: recorded hourly by QuantBlocks.") : tr("No IV recorded for this contract yet.")}
            </p>
          )}
        </>
      )}
    </section>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-line-hair px-2 py-1.5">
      <div className="text-[11px] text-ink-3">{label}</div>
      <div className="tabular-nums text-ink-1">{value}</div>
    </div>
  );
}
