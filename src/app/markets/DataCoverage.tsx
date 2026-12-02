/**
 * Data coverage — what history is stored for backtests (formerly /market-data).
 * Server component: queries TimescaleDB coverage and recent ingestion jobs.
 */

import { UiText } from "@/lib/i18n/I18nProvider";
import { CoverageTable } from "./CoverageTable";
import { MarketDataRefresher } from "./MarketDataRefresher";
import { getTimescaleRepo } from "@/lib/market-data/storage/timescale.repo";
import { prisma } from "@/lib/prisma";
import type {
  CandleCoverageSeries,
  FundingRateCoverageSeries,
  OpenInterestCoverageSeries,
  LiquidationCoverageSeries,
  LongShortRatioCoverageSeries,
} from "@/lib/market-data/storage/timescale.repo";

const DAY_MS = 86_400_000;

type Health = "Healthy" | "Stale" | "Empty";
const HEALTH_STYLE: Record<Health, { bg: string; fg: string }> = {
  Healthy: { bg: "var(--green-bg)", fg: "var(--green)" },
  Stale: { bg: "var(--sage-bg)", fg: "var(--sage-ink)" },
  Empty: { bg: "var(--surface-2)", fg: "var(--text-2)" },
};

/** Healthy when the freshest series was updated within `maxAgeDays`. */
function healthOf(newest: Date[], maxAgeDays: number): Health {
  if (newest.length === 0) return "Empty";
  const latest = Math.max(...newest.map((d) => d.getTime()));
  return Date.now() - latest <= maxAgeDays * DAY_MS ? "Healthy" : "Stale";
}

function fmtN(n: number) {
  return n.toLocaleString("en-US");
}

export async function DataCoverage() {
  const repo = getTimescaleRepo();
  const [candles, funding, oi, liq, ls, jobs] = await Promise.all([
    repo.getCandleCoverage().catch(() => [] as CandleCoverageSeries[]),
    repo.getFundingRateCoverage().catch(() => [] as FundingRateCoverageSeries[]),
    repo.getOpenInterestCoverage().catch(() => [] as OpenInterestCoverageSeries[]),
    repo.getLiquidationCoverage().catch(() => [] as LiquidationCoverageSeries[]),
    repo.getLongShortRatioCoverage().catch(() => [] as LongShortRatioCoverageSeries[]),
    prisma.ingestionJob.findMany({ orderBy: { createdAt: "desc" }, take: 20 }).catch(() => []),
  ]);

  const datasets = [
    { name: "OHLCV candles", series: candles.length, rows: candles.reduce((s, r) => s + r.barCount, 0), health: healthOf(candles.map((c) => c.newestBar), 2), note: "Binance + Hyperliquid · 1m–1d" },
    { name: "Funding rates", series: funding.length, rows: funding.reduce((s, r) => s + r.count, 0), health: healthOf(funding.map((c) => c.newest), 3), note: "Charged per open position per bar" },
    { name: "Open interest", series: oi.length, rows: oi.reduce((s, r) => s + r.count, 0), health: healthOf(oi.map((c) => c.newest), 3), note: "Perpetual open interest snapshots" },
    { name: "Liquidations", series: liq.length, rows: liq.reduce((s, r) => s + r.count, 0), health: healthOf(liq.map((c) => c.newest), 3), note: "CoinGlass · needs COINGLASS_API_KEY" },
    { name: "Long / short ratio", series: ls.length, rows: ls.reduce((s, r) => s + r.count, 0), health: healthOf(ls.map((c) => c.newest), 3), note: "CoinGlass · needs COINGLASS_API_KEY" },
  ] as const;
  const failed = jobs.filter((j) => j.status === "failed").length;
  const running = jobs.filter((j) => j.status === "running").length;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <span className="text-[12.5px] text-ink-2">
          {fmtN(datasets.reduce((s, d) => s + d.rows, 0))} <UiText text="stored rows" />
        </span>
        <MarketDataRefresher />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {datasets.map((d) => (
          <section key={d.name} className="flex flex-col gap-1.5 rounded-lg bg-surface px-4 py-3.5">
            <div className="flex items-center justify-between">
              <h2 className="text-[13.5px] font-medium"><UiText text={d.name} /></h2>
              <span className="rounded-[10px] px-2 py-0.5 text-[11.5px]" style={{ background: HEALTH_STYLE[d.health].bg, color: HEALTH_STYLE[d.health].fg }}>
                <UiText text={d.health} />
              </span>
            </div>
            <div className="text-[20px]">{fmtN(d.series)} <span className="text-[13px] text-ink-3"><UiText text="series" /></span></div>
            <div className="text-[12px] text-ink-2">{fmtN(d.rows)} <UiText text="rows" /> · <UiText text={d.note} /></div>
          </section>
        ))}
        <section className="flex flex-col gap-1.5 rounded-lg bg-surface px-4 py-3.5">
          <div className="flex items-center justify-between">
            <h2 className="text-[13.5px] font-medium"><UiText text="Ingest jobs" /></h2>
            <span className="rounded-[10px] px-2 py-0.5 text-[11.5px]" style={{ background: failed ? "var(--red-bg)" : "var(--green-bg)", color: failed ? "var(--red)" : "var(--green)" }}>
              <UiText text={failed ? `${failed} failed` : "Healthy"} />
            </span>
          </div>
          <div className="text-[20px]">{running} <span className="text-[13px] text-ink-3"><UiText text="running" /></span></div>
          <div className="text-[12px] text-ink-2">
            <UiText text="Last run" /> · {jobs[0]?.startedAt ? jobs[0].startedAt.toISOString().slice(0, 16).replace("T", " ") : "—"}
          </div>
        </section>
      </div>

      <section className="rounded-lg bg-surface px-4 py-3.5">
        <h2 className="mb-1.5 text-[13.5px] font-medium"><UiText text="Universe caveats" /></h2>
        <p className="text-[12.5px] leading-[1.55] text-ink-2">
          <UiText text="Perp universes contain surviving symbols only. Backtests that rank or select across markets are biased upward unless delisted symbols are ingested with" />{" "}
          <code className="hl-code rounded bg-surface-alt px-1 py-0.5 text-[11.5px]">--includeDelisted</code>.{" "}
          <UiText text="Every backtest shows this next to its results." />
        </p>
      </section>

      {[
        { title: "OHLCV candles", rows: candles, label: "Bars", empty: "No candle data ingested yet. Run: npm run ingest", open: true },
        { title: "Funding rates", rows: funding, label: "Events", empty: "No funding rate data ingested yet. Run: npm run ingest -- --dataType funding_rate" },
        { title: "Open interest", rows: oi, label: "Snapshots", empty: "No open interest data ingested yet. Run: npm run ingest -- --dataType open_interest" },
        { title: "Liquidations", rows: liq, label: "Bars", empty: "No liquidation data ingested yet. Run: npm run ingest -- --dataType liquidation --symbol BTC" },
        { title: "Long / short ratio", rows: ls, label: "Rows", empty: "No long/short ratio data ingested yet. Run: npm run ingest -- --dataType long_short --symbol BTC" },
      ].map((t) => (
        <details key={t.title} className="rounded-lg bg-surface px-4 py-3" open={t.open}>
          <summary className="cursor-pointer text-[13px]">
            <UiText text={t.title} /> <span className="ml-2 text-[12px] text-ink-3">{fmtN(t.rows.length)} <UiText text="series" /></span>
          </summary>
          <div className="mt-3"><CoverageTable rows={t.rows} countLabel={t.label} empty={t.empty} /></div>
        </details>
      ))}

      <section className="overflow-hidden rounded-lg bg-surface">
        <h2 className="px-4 pb-2 pt-3.5 text-[13.5px] font-medium"><UiText text="Recent ingestion jobs" /> <span className="text-[12px] font-normal text-ink-3"><UiText text="last 20" /></span></h2>
        {jobs.length === 0 ? (
          <p className="px-4 pb-4 text-[12.5px] text-ink-3"><UiText text="No ingestion jobs recorded yet." /></p>
        ) : (
          <div className="overflow-x-auto">
            <table className="coverage-table">
              <thead>
                <tr>
                  {["Status", "Type", "Exchange", "Symbol", "TF", "Rows", "Started", "Error"].map((h) => (
                    <th key={h}><UiText text={h} /></th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => (
                  <tr key={job.id} className="hl-row">
                    <td style={{ color: job.status === "failed" ? "var(--red)" : job.status === "completed" ? "var(--green)" : "var(--text-2)" }}><UiText text={job.status} /></td>
                    <td><UiText text={job.dataType} /></td>
                    <td>{job.exchange}</td>
                    <td>{job.symbol}</td>
                    <td>{job.timeframe}</td>
                    <td>{job.rowsInserted != null ? fmtN(job.rowsInserted) : "—"}</td>
                    <td>{job.startedAt ? job.startedAt.toISOString().slice(0, 16).replace("T", " ") : "—"}</td>
                    <td className="max-w-xs truncate text-loss"><UiText text={job.error ?? ""} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <details className="rounded-lg bg-surface px-4 py-3">
        <summary className="cursor-pointer text-[13px]"><UiText text="Ingest commands" /></summary>
        <pre className="hl-code mt-3 overflow-x-auto rounded-lg bg-[#0d171c] p-3 text-[11.5px] leading-[1.7] text-[#d1d9db]">{`# OHLCV candles (default)
npm run ingest
npm run ingest -- --exchange bybit --symbol "BTC/USDT:USDT" --days 180
# Funding rates
npm run ingest -- --dataType funding_rate --days 365
# Open interest
npm run ingest -- --dataType open_interest --timeframe 1h
# Liquidations — requires COINGLASS_API_KEY
npm run ingest -- --dataType liquidation --symbol BTC --timeframe 1h
# Long/short ratios — requires COINGLASS_API_KEY
npm run ingest -- --dataType long_short --symbol BTC --timeframe 1d`}</pre>
      </details>
    </div>
  );
}
