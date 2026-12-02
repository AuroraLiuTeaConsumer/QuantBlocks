"use client";
import Link from "next/link";
import { useLiveMarkets, price, signed } from "../markets/useLiveMarkets";
import { CoinBadge } from "./CoinBadge";
import { Sparkline } from "./Sparkline";
export function MarketsGlance() {
  const { rows, error, loading } = useLiveMarkets();
  const movers = [...rows]
    .filter((r) => !r.stale && r.changePct !== null)
    .sort((a, b) => Math.abs(b.changePct!) - Math.abs(a.changePct!))
    .slice(0, 4);
  return (
    <section>
      <div className="flex justify-between mb-3">
        <span className="font-bold">
          Markets · Top movers{" "}
          <span className="text-xs font-normal text-ink-3">Crypto & equity perpetuals · 24h</span>
        </span>
        <Link className="text-accent text-xs" href="/markets">
          View all →
        </Link>
      </div>
      {error && (
        <p role="alert" className="text-loss text-xs mb-3">
          {error}
        </p>
      )}
      {loading && <p className="text-ink-3 text-sm">Loading exchange quotes…</p>}
      {!loading && !movers.length && (
        <p className="text-ink-3 text-sm">
          No fresh quotes. Waiting for the market-data collector.
        </p>
      )}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {movers.map((row) => (
          <Link
            key={`${row.exchange}:${row.symbol}`}
            href={`/markets?exchange=${row.equity ? "stocks" : row.exchange}`}
            className="bg-surface border border-line rounded-xl p-3 flex gap-2 items-center"
          >
            <CoinBadge sym={row.coin} />
            <div className="flex-1">
              <div className="font-semibold text-sm">{row.coin}</div>
              <div className="text-[10px] text-ink-3">
                {row.exchange} · {row.equity ? "Equity perp" : row.priceKind}
              </div>
              <div className="font-mono text-xs">${price(row.price)}</div>
            </div>
            <div>
              <div className={`text-xs ${(row.changePct ?? 0) >= 0 ? "text-profit" : "text-loss"}`}>
                {signed(row.changePct)}
              </div>
              {row.spark.length > 1 && (
                <Sparkline
                  data={row.spark}
                  positive={(row.changePct ?? 0) >= 0}
                  width={44}
                  height={20}
                />
              )}
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}
