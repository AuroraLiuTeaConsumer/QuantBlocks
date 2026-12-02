"use client";
import { useUITranslation, useT, useLang } from "@/lib/i18n/I18nProvider";
import { useEffect, useState } from "react";
import Link from "next/link";
import { GlobalNav } from "@/components/nav/GlobalNav";
import { CoinBadge } from "@/components/portfolio/CoinBadge";
import { Sparkline } from "@/components/portfolio/Sparkline";
import { useLiveMarkets, price, signed, volume } from "@/components/markets/useLiveMarkets";

export default function MarketsPage() {
  const { lang } = useLang();
  const tr = useUITranslation();
  const t = useT();
  const { data, rows, error, loading, now } = useLiveMarkets();
  const [query, setQuery] = useState("");
  const [exchange, setExchange] = useState("all");
  const [sort, setSort] = useState("volume");
  useEffect(() => {
    const ex = new URLSearchParams(window.location.search).get("exchange");
    if (ex === "binance" || ex === "hyperliquid" || ex === "stocks") setExchange(ex);
  }, []);
  const filtered = rows
    .filter(
      (r) =>
        (exchange === "all" || exchange === r.exchange || (exchange === "stocks" && r.equity)) &&
        r.coin.toLowerCase().includes(query.toLowerCase()),
    )
    .sort((a, b) =>
      sort === "volume"
        ? (b.quoteVolume ?? -1) - (a.quoteVolume ?? -1)
        : sort === "change"
          ? Math.abs(b.changePct ?? 0) - Math.abs(a.changePct ?? 0)
          : b.price - a.price,
    );
  const gaps =
    data?.series.filter(
      (s) =>
        s.error || s.stale || (s.cursor && s.latest && new Date(s.cursor) < new Date(s.latest)),
    ).length ?? 0;
  return (
    <>
      <GlobalNav active="markets" />
      <main className="max-w-[1200px] mx-auto px-5 py-6">
        <h1 className="text-2xl font-bold">{t("markets.title")}</h1>
        <p className="text-xs text-ink-2 mt-2">
          {tr("Exchange quotes · refresh every 5s · Binance last trade / Hyperliquid mid or mark · USD equivalent · Equity perpetuals show Binance contract prices and rolling 24h change")}
        </p>
        <div className="flex flex-wrap gap-3 my-4">
          {data?.feeds.map((feed) => (
            <span key={feed.exchange} className="text-xs border border-line rounded p-2">
              {feed.exchange}:{" "}
              {now - new Date(feed.heartbeat).getTime() > 30000
                ? tr("Collector offline")
                : feed.connected
                  ? tr("WebSocket connected")
                  : tr("REST fallback / reconnecting")}
              {feed.error && ` · ${feed.error}`}
            </span>
          ))}
        </div>
        {error && (
          <p role="alert" className="text-loss text-sm mb-3">
            {tr(error)} {tr("Previously received quotes are marked stale.")}
          </p>
        )}
        {data && (
          <p className="text-xs text-ink-3 mb-3">
            {rows.length}/{data.marketCount} {tr("markets reporting ·")} {gaps} {tr("candle series catching up, missing or delayed. Funding rates show their own settlement interval.")}
          </p>
        )}
        {data && gaps > 0 && (
          <details className="text-xs mb-4">
            <summary className="cursor-pointer">{tr("Candle coverage and recovery status")}</summary>
            <div className="max-h-56 overflow-auto mt-2">
              {data.series
                .filter(
                  (s) =>
                    s.error ||
                    s.stale ||
                    (s.cursor && s.latest && new Date(s.cursor) < new Date(s.latest)),
                )
                .map((s) => (
                  <p key={`${s.exchange}:${s.symbol}:${s.timeframe}`}>
                    {s.exchange} {s.symbol.split("/")[0]} {s.timeframe} {tr("· latest:")}{" "}
                    {s.latest ?? tr("none")} · {s.error ? tr(s.error) : tr("repairing from {start}", { start: s.cursor ?? tr("startup") })}
                  </p>
                ))}
            </div>
          </details>
        )}
        <div className="flex flex-wrap gap-3 mb-4">
          <input
            aria-label={tr("Search markets")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={tr("Search BTC, AAPL…")}
            className="border border-line rounded p-2 text-sm"
          />
          <select
            aria-label={tr("Exchange")}
            value={exchange}
            onChange={(e) => setExchange(e.target.value)}
            className="border border-line rounded p-2 text-sm"
          >
            <option value="all">{tr("All exchanges")}</option>
            <option value="stocks">{tr("Binance · US equity perps")}</option>
            <option value="binance">{tr("Binance")}</option>
            <option value="hyperliquid">Hyperliquid</option>
          </select>
          <select
            aria-label={tr("Sort markets")}
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            className="border border-line rounded p-2 text-sm"
          >
            <option value="volume">{tr("Volume")}</option>
            <option value="change">{tr("Change")}</option>
            <option value="price">{tr("Price")}</option>
          </select>
        </div>
        <div className="overflow-auto border border-line rounded-xl">
          <table className="w-full text-xs whitespace-nowrap">
            <thead className="bg-surface-alt text-ink-3">
              <tr>
                {[
                  "Market / exchange",
                  "Price",
                  "Change",
                  "Volume",
                  "Funding / interval",
                  "7d stored trend",
                  "Quote time",
                  "Action",
                ].map((h) => (
                  <th key={h} className="text-left p-3">
                    {tr(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <tr key={`${r.exchange}:${r.symbol}`} className="border-t border-line">
                  <td className="p-3">
                    <div className="flex items-center gap-2">
                      <CoinBadge sym={r.coin} />
                      <div className="font-semibold">
                        {r.coin}
                        <div className="font-normal text-ink-3">
                          {r.exchange}
                          {r.equity && tr(" · Equity perp")}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="p-3 font-mono">
                    ${price(r.price)}
                    <div className="text-ink-3 text-[10px]">
                      {tr(r.priceKind)}
                      {r.stale ? tr(" · STALE") : ""}
                    </div>
                  </td>
                  <td className={`p-3 ${(r.changePct ?? 0) >= 0 ? "text-profit" : "text-loss"}`}>
                    {signed(r.changePct)}
                  </td>
                  <td className="p-3">
                    {r.quoteVolume === null ? "—" : `$${volume(r.quoteVolume, lang)}`}
                  </td>
                  <td className="p-3">
                    {r.fundingRate === null ? "—" : `${(r.fundingRate * 100).toFixed(4)}%`}
                    {r.fundingIntervalHours !== null && ` / ${r.fundingIntervalHours}h`}
                  </td>
                  <td className="p-3">
                    {r.spark.length > 1 ? (
                      <Sparkline
                        data={r.spark}
                        positive={r.spark.at(-1)! >= r.spark[0]}
                        width={80}
                        height={28}
                      />
                    ) : (
                      tr("Insufficient history")
                    )}
                  </td>
                  <td className={`p-3 ${r.stale ? "text-loss" : "text-ink-3"}`}>
                    {new Date(r.observedAt).toLocaleString(lang)} {r.stale ? tr("Delayed") : ""}
                  </td>
                  <td className="p-3">
                    {r.equity ? (
                      "—"
                    ) : r.instrument ? (
                      <Link
                        className="text-accent"
                        href={`/strategies?create=1&instrument=${encodeURIComponent(r.instrument)}`}
                      >
                        {tr("+ Strategy")}
                      </Link>
                    ) : (
                      <Link className="text-accent" href="/strategies?create=1">
                        {tr("Select in portfolio")}
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!filtered.length && (
            <p className="p-8 text-center text-ink-3">
              {loading
                ? tr("Loading exchange quotes…")
                : rows.length
                  ? exchange === "stocks"
                    ? tr("No matching stock quotes received")
                    : tr("No matching markets")
                  : tr("Waiting for live collector. No sample prices are displayed.")}
            </p>
          )}
        </div>
      </main>
    </>
  );
}
