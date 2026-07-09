"use client";

import { useState } from "react";
import Link from "next/link";
import { GlobalNav } from "@/components/nav/GlobalNav";
import { Dropdown } from "@/components/markets/Dropdown";
import { CoinBadge } from "@/components/portfolio/CoinBadge";
import { Sparkline } from "@/components/portfolio/Sparkline";
import { MARKETS, fmtPrice, fmtSigned } from "@/lib/mock/markets";
import { INSTRUMENT_MAP } from "@/lib/market-data/types";
import { useT } from "@/lib/i18n/I18nProvider";

type SortKey = "volume" | "chg" | "price";

const COL_TEMPLATE =
  "minmax(160px,1.3fr) 120px 110px 110px 130px 110px 130px";

export default function MarketsPage() {
  const t = useT();
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<SortKey>("volume");
  const [hover, setHover] = useState<string | null>(null);

  const SORT_OPTIONS = [
    { value: "volume", label: t("markets.sort.volume") },
    { value: "chg", label: t("markets.sort.change") },
    { value: "price", label: t("markets.sort.price") },
  ];

  const filtered = MARKETS.filter(
    (r) =>
      r.sym.toLowerCase().includes(q.toLowerCase()) ||
      r.name.toLowerCase().includes(q.toLowerCase()),
  );

  const sorted = [...filtered].sort((a, b) => {
    if (sort === "volume") return b.volNum - a.volNum;
    if (sort === "chg") return Math.abs(b.chg) - Math.abs(a.chg);
    return b.price - a.price;
  });

  return (
    <>
      <GlobalNav active="markets" />
      <main className="max-w-[1080px] mx-auto px-[22px] py-6 pb-14">
        <div className="flex items-baseline justify-between mb-1">
          <h1 className="text-[22px] font-extrabold tracking-tight text-ink-1">
            {t("markets.title")}
          </h1>
          <span className="text-[12px] text-ink-3">{t("markets.subtitle")}</span>
        </div>
        <p className="text-[12.5px] text-ink-2 mb-5">{t("markets.intro")}</p>

        {/* Controls */}
        <div className="flex items-center justify-between mb-4">
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("markets.search")}
            className="px-3 py-1.5 text-[12px] bg-surface border border-line-strong rounded-md w-56 focus:outline-none focus:ring-1 focus:ring-accent"
          />
          <Dropdown
            value={sort}
            options={SORT_OPTIONS}
            onChange={(v) => setSort(v as SortKey)}
          />
        </div>

        {/* Table */}
        <div className="bg-surface border border-line rounded-xl overflow-hidden">
          {/* Header */}
          <div
            className="grid bg-surface-alt py-2 px-4 text-[10px] font-semibold uppercase tracking-wider text-ink-3"
            style={{ gridTemplateColumns: COL_TEMPLATE }}
          >
            <div>{t("col.market")}</div>
            <div className="text-right">{t("col.price")}</div>
            <div className="text-right">{t("col.24h")}</div>
            <div className="text-right">{t("col.24hVolume")}</div>
            <div className="text-right">{t("col.funding")}</div>
            <div>{t("col.7dTrend")}</div>
            <div>{t("col.action")}</div>
          </div>

          {/* Rows */}
          {sorted.map((row) => {
            const instr = `${row.sym}-PERP`;
            const href = `/strategies?create=1${instr in INSTRUMENT_MAP ? `&instrument=${instr}` : ""}`;
            return (
              <div
                key={row.sym}
                className="grid items-center border-t border-line px-4 py-2.5 hover:bg-surface-alt transition-colors"
                style={{ gridTemplateColumns: COL_TEMPLATE }}
                onMouseEnter={() => setHover(row.sym)}
                onMouseLeave={() => setHover(null)}
              >
                {/* Market */}
                <div className="flex items-center gap-2">
                  <CoinBadge sym={row.sym} size={28} />
                  <div className="min-w-0">
                    <span className="font-mono font-semibold text-[13px] text-ink-1">
                      {row.sym}
                    </span>
                    <span className="text-ink-3 font-mono text-[12px]">-PERP</span>
                    <span className="text-[11px] text-ink-2 ml-2">{row.name}</span>
                  </div>
                </div>

                {/* Price */}
                <div className="font-mono text-[13px] text-ink-1 text-right">
                  {fmtPrice(row.price)}
                </div>

                {/* 24h */}
                <div
                  className={`font-mono text-[12.5px] font-semibold text-right ${
                    row.chg >= 0 ? "text-profit" : "text-loss"
                  }`}
                >
                  {fmtSigned(row.chg)}
                </div>

                {/* 24h Volume */}
                <div className="font-mono text-[12px] text-ink-2 text-right">
                  ${row.vol}
                </div>

                {/* Funding */}
                <div
                  className={`font-mono text-[12px] text-right ${
                    row.funding < 0 ? "text-loss" : "text-ink-2"
                  }`}
                >
                  {row.funding >= 0 ? "+" : ""}
                  {(row.funding * 100).toFixed(4)}%
                </div>

                {/* 7d sparkline */}
                <div>
                  <Sparkline
                    data={row.spark}
                    positive={row.chg >= 0}
                    width={80}
                    height={32}
                  />
                </div>

                {/* Action */}
                <div>
                  <Link
                    href={href}
                    className={`px-3 py-1 text-[11px] font-semibold rounded-md border transition-all ${
                      hover === row.sym
                        ? "bg-accent text-white border-accent hover:brightness-95"
                        : "border-line text-ink-2 hover:bg-accent hover:text-white hover:border-accent"
                    }`}
                  >
                    {t("action.addStrategy")}
                  </Link>
                </div>
              </div>
            );
          })}

          {sorted.length === 0 && (
            <div className="py-10 text-center text-[12px] text-ink-3">
              No results for &ldquo;{q}&rdquo;
            </div>
          )}
        </div>
      </main>
    </>
  );
}
