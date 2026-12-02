"use client";

import { useState } from "react";
import { useLang, useT, useUITranslation } from "@/lib/i18n/I18nProvider";
import type {
  CandleCoverageSeries,
  FundingRateCoverageSeries,
  OpenInterestCoverageSeries,
  LiquidationCoverageSeries,
} from "@/lib/market-data/storage/timescale.repo";

type Series =
  | CandleCoverageSeries
  | FundingRateCoverageSeries
  | OpenInterestCoverageSeries
  | LiquidationCoverageSeries;
const pageSize = 20;

export function CoverageTable({
  rows,
  countLabel,
  empty,
}: {
  rows: Series[];
  countLabel: string;
  empty: string;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const tr = useUITranslation();
  const t = useT();
  const { lang } = useLang();
  if (!rows.length) return <p className="p-3 text-ink-2">{tr(empty)}</p>;
  const filtered = rows.filter((row) =>
    row.symbol.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const pageCount = Math.ceil(filtered.length / pageSize);
  const current = Math.max(0, Math.min(page, pageCount - 1));
  const start = current * pageSize;
  const visible = filtered.slice(start, start + pageSize);
  const columns = [
    ...("exchange" in rows[0] ? ["Exchange"] : []),
    "Symbol",
    ...("timeframe" in rows[0] ? ["Timeframe"] : []),
    ...("source" in rows[0] ? ["Source"] : []),
    countLabel,
    "Oldest",
    "Newest",
  ];
  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 pb-3 text-[12px]">
        <input
          type="search"
          aria-label={t("data.search")}
          placeholder={t("data.search")}
          className="hl-input h-8 text-[12.5px]"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPage(0);
          }}
        />
        <span className="ml-auto tabular-nums">
          {visible.length ? start + 1 : 0}–{start + visible.length} /{" "}
          {filtered.length.toLocaleString(lang)}
        </span>
        <button
          aria-label={t("data.previous")}
          className="hl-btn-outline h-7 px-2 disabled:opacity-30"
          disabled={!current}
          onClick={() => setPage(current - 1)}
        >
          ←
        </button>
        <button
          aria-label={t("data.next")}
          className="hl-btn-outline h-7 px-2 disabled:opacity-30"
          disabled={current + 1 >= pageCount}
          onClick={() => setPage(current + 1)}
        >
          →
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="coverage-table">
          <thead>
            <tr>
              {columns.map((col) => (
                <th key={col}>{tr(col)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const venue = "exchange" in row ? row.exchange : row.source;
              const interval = "timeframe" in row ? row.timeframe : "";
              const candle = "barCount" in row;
              return (
                <tr key={`${venue}/${row.symbol}/${interval}`}>
                  {"exchange" in row && <td>{row.exchange}</td>}
                  <td>{row.symbol}</td>
                  {"timeframe" in row && <td>{interval}</td>}
                  {"source" in row && <td>{row.source}</td>}
                  <td>{(candle ? row.barCount : row.count).toLocaleString(lang)}</td>
                  <td>{(candle ? row.oldestBar : row.oldest).toISOString().slice(0, 10)}</td>
                  <td>{(candle ? row.newestBar : row.newest).toISOString().slice(0, 10)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!visible.length && <p className="p-4 text-center text-ink-2">{tr("No matching markets")}</p>}
    </div>
  );
}
