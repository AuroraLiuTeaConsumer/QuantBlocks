"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { GlobalNav } from "@/components/nav/GlobalNav";
import { CoinBadge } from "@/components/portfolio/CoinBadge";
import { Sparkline } from "@/components/portfolio/Sparkline";
import { useLiveMarkets, price, signed, volume } from "@/components/markets/useLiveMarkets";
import { useT } from "@/lib/i18n/I18nProvider";

export default function MarketsPage() {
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
          Exchange quotes · refresh every 5s · Binance last trade / Hyperliquid mid or mark · USD
          equivalent · Equity perpetuals show Binance contract prices and rolling 24h change
        </p>
        <div className="flex flex-wrap gap-3 my-4">
          {data?.feeds.map((feed) => (
            <span key={feed.exchange} className="text-xs border border-line rounded p-2">
              {feed.exchange}:{" "}
              {now - new Date(feed.heartbeat).getTime() > 30000
                ? "Collector offline"
                : feed.connected
                  ? "WebSocket connected"
                  : "REST fallback / reconnecting"}
              {feed.error && ` · ${feed.error}`}
            </span>
          ))}
        </div>
        {error && (
          <p role="alert" className="text-loss text-sm mb-3">
            {error} Previously received quotes are marked stale.
          </p>
        )}
        {data && (
          <p className="text-xs text-ink-3 mb-3">
            {rows.length}/{data.marketCount} markets reporting · {gaps} candle series catching up,
            missing or delayed. Funding rates show their own settlement interval.
          </p>
        )}
        {data && gaps > 0 && (
          <details className="text-xs mb-4">
            <summary className="cursor-pointer">Candle coverage and recovery status</summary>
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
                    {s.exchange} {s.symbol.split("/")[0]} {s.timeframe} · latest:{" "}
                    {s.latest ?? "none"} · {s.error ?? `repairing from ${s.cursor ?? "startup"}`}
                  </p>
                ))}
            </div>
          </details>
        )}
        <div className="flex flex-wrap gap-3 mb-4">
          <input
            aria-label="Search markets"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search BTC, AAPL…"
            className="border border-line rounded p-2 text-sm"
          />
          <select
            aria-label="Exchange"
            value={exchange}
            onChange={(e) => setExchange(e.target.value)}
            className="border border-line rounded p-2 text-sm"
          >
            <option value="all">All exchanges</option>
            <option value="stocks">Binance · US equity perps</option>
            <option value="binance">Binance</option>
            <option value="hyperliquid">Hyperliquid</option>
          </select>
          <select
            aria-label="Sort markets"
            value={sort}
            onChange={(e) => setSort(e.target.value)}
            className="border border-line rounded p-2 text-sm"
          >
            <option value="volume">Volume</option>
            <option value="change">Change</option>
            <option value="price">Price</option>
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
                    {h}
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
                          {r.equity && " · Equity perp"}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="p-3 font-mono">
                    ${price(r.price)}
                    <div className="text-ink-3 text-[10px]">
                      {r.priceKind}
                      {r.stale ? " · STALE" : ""}
                    </div>
                  </td>
                  <td className={`p-3 ${(r.changePct ?? 0) >= 0 ? "text-profit" : "text-loss"}`}>
                    {signed(r.changePct)}
                  </td>
                  <td className="p-3">
                    {r.quoteVolume === null ? "—" : `$${volume(r.quoteVolume)}`}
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
                      "Insufficient history"
                    )}
                  </td>
                  <td className={`p-3 ${r.stale ? "text-loss" : "text-ink-3"}`}>
                    {new Date(r.observedAt).toLocaleString()} {r.stale ? "Delayed" : ""}
                  </td>
                  <td className="p-3">
                    {r.equity ? (
                      "—"
                    ) : r.instrument ? (
                      <Link
                        className="text-accent"
                        href={`/strategies?create=1&instrument=${encodeURIComponent(r.instrument)}`}
                      >
                        + Strategy
                      </Link>
                    ) : (
                      <Link className="text-accent" href="/strategies?create=1">
                        Select in portfolio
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
                ? "Loading exchange quotes…"
                : rows.length
                  ? exchange === "stocks"
                    ? "No matching stock quotes received"
                    : "No matching markets"
                  : "Waiting for live collector. No sample prices are displayed."}
            </p>
          )}
        </div>
      </main>
    </>
  );
}
