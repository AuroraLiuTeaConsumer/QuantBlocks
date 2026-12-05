"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLang, useUITranslation } from "@/lib/i18n/I18nProvider";
import { CoinBadge } from "@/components/portfolio/CoinBadge";
import { useLiveMarkets, price, signed, volume } from "@/components/markets/useLiveMarkets";
import { useNewStrategy } from "@/components/new-strategy/NewStrategyProvider";
import { OptionsView } from "@/components/markets/OptionsView";

type Tab = "watch" | "options" | "coverage";

function BigSpark({ data }: { data: number[] }) {
  if (data.length < 2) return <div className="flex h-[120px] items-center justify-center rounded-lg bg-[#fafbfc] text-[12px] text-ink-3">—</div>;
  const W = 320;
  const H = 120;
  const lo = Math.min(...data);
  const hi = Math.max(...data);
  const span = hi - lo || 1;
  const d = data.map((v, i) => `${i ? "L" : "M"}${((i / (data.length - 1)) * W).toFixed(1)} ${(H - 6 - ((v - lo) / span) * (H - 12)).toFixed(1)}`).join("");
  const up = data[data.length - 1] >= data[0];
  return (
    <svg width="100%" height={H} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true" className="block rounded-lg bg-[#fafbfc]">
      <path d={d} fill="none" stroke={up ? "#199670" : "#d75c75"} strokeWidth={1.8} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function MarketsView({ coverage }: { coverage: ReactNode }) {
  const { lang } = useLang();
  const tr = useUITranslation();
  const { openNewStrategy } = useNewStrategy();
  const { data, rows, error, loading } = useLiveMarkets();
  const [tab, setTab] = useState<Tab>("watch");
  const [query, setQuery] = useState("");
  const [exchange, setExchange] = useState("all");
  const [sort, setSort] = useState("volume");
  const [selected, setSelected] = useState<string | null>(null);
  const [sheet, setSheet] = useState(false);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const t = p.get("tab");
    if (t === "coverage" || t === "options") setTab(t);
    const ex = p.get("exchange");
    if (ex === "binance" || ex === "hyperliquid" || ex === "stocks") setExchange(ex);
    const q = p.get("q");
    if (q) setQuery(q);
  }, []);

  const filtered = useMemo(
    () =>
      rows
        .filter((r) => (exchange === "all" || exchange === r.exchange || (exchange === "stocks" && r.equity)) && r.coin.toLowerCase().includes(query.trim().toLowerCase()))
        .sort((a, b) =>
          sort === "volume" ? (b.quoteVolume ?? -1) - (a.quoteVolume ?? -1) : sort === "change" ? Math.abs(b.changePct ?? 0) - Math.abs(a.changePct ?? 0) : b.price - a.price,
        ),
    [rows, exchange, query, sort],
  );
  const key = (r: (typeof rows)[number]) => `${r.exchange}:${r.symbol}`;
  const sel = filtered.find((r) => key(r) === selected) ?? filtered[0];
  const stored = sel ? (data?.series ?? []).filter((s) => s.exchange === sel.exchange && s.symbol === sel.symbol && s.latest) : [];
  const gaps = data?.series.filter((s) => s.error || s.stale || (s.cursor && s.latest && new Date(s.cursor) < new Date(s.latest))).length ?? 0;
  const feedState = (ex: "binance" | "hyperliquid") => data?.feeds.find((f) => f.exchange === ex);

  const detail = sel ? (
    <>
              <div className="flex items-center gap-2.5">
                <CoinBadge sym={sel.coin} size={30} />
                <div>
                  <div className="text-[15px]">{sel.coin}</div>
                  <div className="text-[11.5px] text-ink-3">{sel.exchange === "binance" ? "Binance" : "Hyperliquid"} · {tr(sel.equity ? "equity perp" : "perp")}</div>
                </div>
                <div className="ml-auto text-right">
                  <div className="text-[17px]">${price(sel.price)}</div>
                  <div className="text-[12px]" style={{ color: (sel.changePct ?? 0) >= 0 ? "var(--green)" : "var(--red)" }}>{signed(sel.changePct)}</div>
                </div>
              </div>
              <BigSpark data={sel.spark} />
              <div className="text-[11.5px] text-ink-3">{tr("7-day stored trend")}</div>
              <div className="grid grid-cols-2 gap-2">
                <div className="rounded-lg border border-line-hair px-2.5 py-2">
                  <div className="text-[12px] text-ink-3">{tr("Funding")}{sel.fundingIntervalHours ? ` / ${sel.fundingIntervalHours}h` : ""}</div>
                  <div className="mt-0.5">{sel.fundingRate === null ? "—" : `${(sel.fundingRate * 100).toFixed(4)}%`}</div>
                </div>
                <div className="rounded-lg border border-line-hair px-2.5 py-2">
                  <div className="text-[12px] text-ink-3">{tr("24h volume")}</div>
                  <div className="mt-0.5">{sel.quoteVolume === null ? "—" : `$${volume(sel.quoteVolume, lang)}`}</div>
                </div>
                <div className="col-span-2 rounded-lg border border-line-hair px-2.5 py-2">
                  <div className="text-[12px] text-ink-3">{tr("Stored history")}</div>
                  <div className="mt-0.5 text-[12px] text-ink-2">
                    {stored.length ? stored.map((s) => s.timeframe).join(", ") + ` · ${tr("latest")} ${stored[0].latest?.slice(0, 10)}` : tr("No stored candles yet")}
                  </div>
                </div>
              </div>
              {!sel.equity && (
                <button type="button" onClick={() => openNewStrategy({ market: sel.instrument ?? sel.symbol })} className="hl-btn-primary h-11 md:h-9">
                  {tr("New strategy on {m}", { m: sel.coin })}
                </button>
              )}
    </>
  ) : null;

  return (
    <main className="desk-page flex flex-col gap-4" style={{ maxWidth: 1320 }}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="hidden md:block">
          <h1 className="desk-title">{tr("Markets")}</h1>
          <p className="mt-1 text-[12.5px] text-ink-2">{tr("Live quotes and the history stored for backtests.")}</p>
        </div>
        <div className="flex gap-2 text-[11.5px]">
          {(["binance", "hyperliquid"] as const).map((ex) => {
            const f = feedState(ex);
            const ok = !!f?.connected;
            return (
              <span key={ex} title={f?.error ?? undefined} className="inline-flex h-6 items-center gap-[5px] rounded-xl px-2.5" style={{ background: ok ? "var(--green-bg)" : "var(--surface-2)", color: ok ? "var(--green)" : "var(--text-2)" }}>
                <span className="h-1.5 w-1.5 rounded-full" style={{ background: ok ? "var(--green)" : "var(--text-3)" }} />
                {ex === "binance" ? "Binance" : "Hyperliquid"} {tr(ok ? "connected" : f ? "reconnecting" : "…")}
              </span>
            );
          })}
        </div>
      </div>

      <div role="tablist" aria-label={tr("Markets view")} className="flex gap-5 border-b border-line">
        {([["watch", "Watchlist", `${rows.length}`], ["options", "Options", ""], ["coverage", "Data coverage", gaps ? tr("{n} delayed", { n: gaps.toLocaleString("en-US") }) : ""]] as const).map(([id, label, n]) => (
          <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)} className="hl-tab pb-2.5 pt-2">
            {tr(label)} <span className="text-[11px] text-ink-3">{n}</span>
          </button>
        ))}
      </div>

      {tab === "coverage" ? (
        coverage
      ) : tab === "options" ? (
        <OptionsView />
      ) : (
        <div className="flex flex-wrap items-start gap-3">
          <section aria-label={tr("Watchlist")} className="min-w-0 flex-[999_1_640px] overflow-hidden rounded-lg bg-surface">
            <div className="flex flex-wrap gap-2 border-b border-line-hair p-3">
              <label className="hl-input flex h-[30px] min-w-[200px] flex-1 items-center gap-1.5 text-ink-3">
                <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="7" cy="7" r="5" /><path d="M11 11l3.5 3.5" /></svg>
                <input aria-label={tr("Filter markets")} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={tr("Filter BTC, NVDA…")} className="min-w-0 flex-1 bg-transparent text-[12.5px] text-ink-1 outline-none" />
              </label>
              <select aria-label={tr("Exchange")} value={exchange} onChange={(e) => setExchange(e.target.value)} className="hl-input h-[30px] text-[12.5px]">
                <option value="all">{tr("All exchanges")}</option>
                <option value="binance">Binance</option>
                <option value="hyperliquid">Hyperliquid</option>
                <option value="stocks">{tr("Equity perps")}</option>
              </select>
              <select aria-label={tr("Sort markets")} value={sort} onChange={(e) => setSort(e.target.value)} className="hl-input h-[30px] text-[12.5px]">
                <option value="volume">{tr("Volume")}</option>
                <option value="change">{tr("24h change")}</option>
                <option value="price">{tr("Price")}</option>
              </select>
            </div>
            {error && <p role="alert" className="px-3 pt-2 text-[12px] text-loss">{tr(error)} {tr("Previously received quotes are marked stale.")}</p>}
            <ul className="flex flex-col md:hidden">
              {filtered.map((r) => {
                const up = (r.changePct ?? 0) >= 0;
                return (
                  <li key={key(r)}>
                    <button type="button" onClick={() => { setSelected(key(r)); setSheet(true); }} className="grid w-full grid-cols-[1fr_auto_76px] items-center gap-3 px-3.5 py-2.5 text-left">
                      <span className="flex min-w-0 items-center gap-2.5">
                        <CoinBadge sym={r.coin} size={26} />
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-[14px]">{r.coin}</span>
                          <span className="truncate text-[11.5px] text-ink-3">{r.exchange === "binance" ? "Binance" : "Hyperliquid"}{r.quoteVolume === null ? "" : ` · $${volume(r.quoteVolume, lang)}`}</span>
                        </span>
                      </span>
                      <span className="text-right text-[14px]">
                        ${price(r.price)}
                        {r.stale && <span className="block text-[10.5px] text-loss">{tr("stale")}</span>}
                      </span>
                      <span className="rounded-md py-1.5 text-center text-[13px] text-white" style={{ background: r.changePct == null ? "var(--text-4)" : up ? "var(--green-mark)" : "var(--red-mark)" }}>{signed(r.changePct)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[640px] border-collapse text-[12.5px]">
                <thead>
                  <tr className="text-left text-[12px] text-ink-3">
                    {["Market", "Price", "24h", "Volume", "Funding", "History"].map((h, i) => (
                      <th key={h} className={`border-b border-line-hair py-2 font-normal ${i === 0 ? "pl-3.5 pr-3" : "px-3"} ${i > 0 && i < 5 ? "text-right" : ""}`}>{tr(h)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((r) => {
                    const active = sel && key(sel) === key(r);
                    const hasHist = (data?.series ?? []).some((s) => s.exchange === r.exchange && s.symbol === r.symbol && s.latest);
                    return (
                      <tr key={key(r)} onClick={() => setSelected(key(r))} className="hl-row cursor-pointer border-b border-line-hair last:border-0" style={active ? { background: "#eefaf8" } : undefined}>
                        <td className="py-[9px] pl-3.5 pr-3">
                          <button type="button" onClick={() => setSelected(key(r))} className="flex items-center gap-2 text-left">
                            <CoinBadge sym={r.coin} size={22} />
                            <span className="flex flex-col">
                              <span>{r.coin}</span>
                              <span className="text-[11px] text-ink-3">{r.exchange === "binance" ? "Binance" : "Hyperliquid"} · {tr(r.equity ? "equity perp" : "perp")}</span>
                            </span>
                          </button>
                        </td>
                        <td className="px-3 text-right">
                          ${price(r.price)}
                          {r.stale && <div className="text-[10.5px] text-loss">{tr("stale")}</div>}
                        </td>
                        <td className="px-3 text-right" style={{ color: (r.changePct ?? 0) >= 0 ? "var(--green)" : "var(--red)" }}>{signed(r.changePct)}</td>
                        <td className="px-3 text-right text-ink-2">{r.quoteVolume === null ? "—" : `$${volume(r.quoteVolume, lang)}`}</td>
                        <td className="px-3 text-right text-ink-2">{r.fundingRate === null ? "—" : `${(r.fundingRate * 100).toFixed(4)}%`}</td>
                        <td className="px-3">
                          <span className="rounded px-1.5 py-0.5 text-[11px]" style={hasHist ? { background: "var(--green-bg)", color: "var(--green)" } : { background: "var(--surface-2)", color: "var(--text-2)" }}>
                            {tr(hasHist ? "Stored" : "None")}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!filtered.length && (
                <p className="p-8 text-center text-ink-3">
                  {loading ? tr("Loading exchange quotes…") : rows.length ? tr("No matching markets") : tr("Waiting for live collector. No sample prices are displayed.")}
                </p>
              )}
            </div>
          </section>

          {sel && (
            <aside aria-label={tr("Market detail")} className="hidden min-w-0 flex-[1_1_340px] flex-col gap-3 rounded-lg bg-surface p-4 md:flex">
              {detail}
            </aside>
          )}
          {sel && sheet && (
            <div className="fixed inset-0 z-50 md:hidden">
              <button type="button" aria-label={tr("Close")} onClick={() => setSheet(false)} className="absolute inset-0 bg-[rgba(19,23,34,0.42)]" />
              <div role="dialog" aria-modal="true" aria-label={tr("Market detail")} className="qb-sheet gap-3 px-4 pb-5 pt-2">
                <span aria-hidden="true" className="mx-auto h-1 w-9 shrink-0 rounded-full bg-line-strong" />
                {detail}
              </div>
            </div>
          )}
        </div>
      )}
    </main>
  );
}
