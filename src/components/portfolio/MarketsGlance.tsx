import Link from "next/link";
import { MARKETS, fmtPrice, fmtSigned } from "@/lib/mock/markets";
import { CoinBadge } from "./CoinBadge";
import { Sparkline } from "./Sparkline";

/** "Markets · Top movers" glance card strip sorted by absolute 24h change. */
export function MarketsGlance() {
  const topMovers = [...MARKETS]
    .sort((a, b) => Math.abs(b.chg) - Math.abs(a.chg))
    .slice(0, 4);

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <span className="text-[15px] font-bold text-ink-1">
          Markets{" "}
          <span className="text-ink-3 font-normal">· Top movers</span>
        </span>
        <Link
          href="/markets"
          className="text-[12px] text-accent font-semibold hover:underline"
        >
          View all →
        </Link>
      </div>

      <div className="grid grid-cols-4 gap-3">
        {topMovers.map((row) => (
          <Link
            key={row.sym}
            href="/markets"
            className="bg-surface border border-line rounded-xl p-3 flex items-center gap-2.5 cursor-pointer hover:shadow-card-hover transition-shadow"
          >
            <CoinBadge sym={row.sym} size={28} />
            <div className="min-w-0 flex-1">
              <div className="font-mono font-semibold text-[12.5px] text-ink-1">
                {row.sym}
              </div>
              <div className="font-mono text-[11.5px] text-ink-2">
                {fmtPrice(row.price)}
              </div>
            </div>
            <div className="shrink-0 text-right">
              <div
                className={`font-mono text-[11.5px] font-semibold ${row.chg >= 0 ? "text-profit" : "text-loss"}`}
              >
                {fmtSigned(row.chg)}
              </div>
              <Sparkline
                data={row.spark}
                positive={row.chg >= 0}
                width={44}
                height={20}
              />
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
