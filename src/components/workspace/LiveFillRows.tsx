"use client";
import { useEffect, useState } from "react";
import { useUITranslation } from "@/lib/i18n/I18nProvider";
import type { TradeLocation } from "./HistoryChart";
import { fmtCompactTime, fmtPrice } from "./format";

type Fill = {
  id: string;
  side: string;
  filledQty: number;
  avgPrice: number | null;
  updatedAt: string;
  session: NonNullable<TradeLocation["market"]>;
};

export function LiveFillRows({
  strategyId,
  locate,
}: {
  strategyId: string;
  locate: (l: TradeLocation) => void;
}) {
  const tr = useUITranslation();
  const [fills, setFills] = useState<Fill[]>([]);
  const [message, setMessage] = useState("Loading…");
  useEffect(() => {
    const abort = new AbortController();
    async function refresh() {
      try {
        const r = await fetch("/api/strategies/" + strategyId + "/live/fills", {
          signal: abort.signal,
          headers: { "x-live-token": sessionStorage.getItem("qb-live-token") ?? "" },
        });
        if (!r.ok)
          throw Error(
            r.status === 401 || r.status === 403
              ? "Unlock live trading to view fills"
              : "Unable to load fills",
          );
        const rows: Fill[] = await r.json();
        if (!abort.signal.aborted) {
          setFills(rows);
          setMessage(rows.length ? "" : "No live trades");
        }
      } catch (e) {
        if (!abort.signal.aborted) {
          setFills([]);
          setMessage(e instanceof Error ? e.message : "Unable to load fills");
        }
      }
    }
    void refresh();
    const timer = setInterval(refresh, 10000);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [strategyId]);
  return (
    <div className="min-h-0 overflow-auto">
      {message && <p className="p-3 text-xs text-ink-2">{tr(message)}</p>}
      {fills.map((f) => (
        <button
          key={f.id}
          type="button"
          title={tr("Locate fill")}
          className="hl-row flex w-full justify-between px-3 py-2 text-xs"
          onClick={() =>
            locate({
              time: f.updatedAt,
              price: f.avgPrice,
              side: f.side,
              label: f.side === "buy" ? "Buy fill" : "Sell fill",
              market: f.session,
            })
          }
        >
          <time dateTime={f.updatedAt} className="whitespace-nowrap text-[11.5px] tabular-nums">{fmtCompactTime(f.updatedAt)}</time>
          <span>
            {tr(f.side === "buy" ? "Buy" : "Sell")} {f.filledQty}
          </span>
          <span>{fmtPrice(f.avgPrice)}</span>
        </button>
      ))}
    </div>
  );
}
