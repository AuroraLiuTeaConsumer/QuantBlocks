#!/usr/bin/env tsx
/**
 * Backfill candles (and optionally funding rates) for a whole universe of
 * instruments, not just one symbol.
 *
 *   npx tsx scripts/ingest-universe.ts --timeframe 1d --days 2200
 *   npx tsx scripts/ingest-universe.ts --timeframe 4h --days 730 --maxSymbols 100
 *   npx tsx scripts/ingest-universe.ts --timeframe 1d --days 2200 --funding
 *   npx tsx scripts/ingest-universe.ts --dryRun
 *
 * Flags
 *   --exchange      binance (default) | bybit | okx
 *   --timeframe     1d (default) | 4h | 1h | …
 *   --days          how far back to request (default 2200, ~6 years)
 *   --minVolume     minimum 24 h quote turnover to include (default 0)
 *   --maxSymbols    cap the universe, highest turnover first
 *   --assetClasses  crypto,unknown (default) — see universe.ts
 *   --rpm           exchange requests per minute for the whole run (default 240)
 *   --funding       also backfill funding-rate history for each symbol
 *   --skipCandles   funding only
 *   --dryRun        print the universe and exit
 *
 * Resumable by construction: ingestion is gap-driven and every insert is
 * ON CONFLICT DO NOTHING, so re-running after an interruption fetches only
 * what is missing.
 */
import { loadEnv } from "./env";
loadEnv();

import { discoverUniverse } from "../src/lib/market-data/universe";
import type { AssetClass, MarketInfo } from "../src/lib/market-data/universe";
import { HistoricalDataIngestionService } from "../src/lib/market-data/ingestion/historical-service";
import { FundingRateIngestionService } from "../src/lib/market-data/ingestion/funding-rate-service";
import { RateLimiter } from "../src/lib/market-data/ingestion/rate-limiter";
import { isTimeframe } from "../src/lib/market-data/types";
import type { Exchange, Timeframe } from "../src/lib/market-data/types";

// ─── Args ────────────────────────────────────────────────────────────────────

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const has = (name: string) => process.argv.includes(`--${name}`);

const exchange = flag("exchange", "binance") as Exchange;
const timeframeArg = flag("timeframe", "1d");
const days = Number(flag("days", "2200"));
const minVolume = Number(flag("minVolume", "0"));
const maxSymbols = Number(flag("maxSymbols", "0")) || undefined;
const rpm = Number(flag("rpm", "240"));
const assetClasses = flag("assetClasses", "crypto,unknown")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean) as AssetClass[];
const wantFunding = has("funding");
const skipCandles = has("skipCandles");
const dryRun = has("dryRun");

if (!isTimeframe(timeframeArg)) {
  console.error(`Invalid --timeframe "${timeframeArg}".`);
  process.exit(1);
}
const timeframe: Timeframe = timeframeArg;

// ─── Main ────────────────────────────────────────────────────────────────────

interface SymbolOutcome {
  symbol: string;
  candleRows: number;
  fundingRows: number;
  error: string | null;
}

async function main() {
  const endTime = new Date();
  const requestedStart = new Date(endTime.getTime() - days * 86_400_000);

  console.log("");
  console.log("QuantBlocks — universe backfill");
  console.log(`  exchange   : ${exchange}`);
  console.log(`  timeframe  : ${timeframe}`);
  console.log(`  window     : ${requestedStart.toISOString()} to ${endTime.toISOString()}`);
  console.log(`  classes    : ${assetClasses.join(", ")}`);
  console.log(`  rate limit : ${rpm} requests/min (shared across all symbols)`);
  console.log(`  candles    : ${skipCandles ? "skipped" : "yes"}   funding: ${wantFunding ? "yes" : "no"}`);
  console.log("");

  const universe = await discoverUniverse({
    exchange,
    minQuoteVolume24h: minVolume,
    maxSymbols,
    assetClasses,
    includeDelisted: has("includeDelisted"),
  });

  console.log(`Universe: ${universe.length} instruments.`);
  if (dryRun) {
    for (const m of universe) {
      console.log(
        `  ${m.symbol.padEnd(22)} ${m.assetClass.padEnd(10)} ` +
          `listed ${m.listedAt ? m.listedAt.toISOString().slice(0, 10) : "n/a"}`,
      );
    }
    return;
  }

  // One limiter for the entire run: the exchange rate-limits per IP, not per
  // symbol, so every request in this process has to queue behind the same gate.
  const limiter = new RateLimiter(rpm);
  const candleService = new HistoricalDataIngestionService(limiter);
  const fundingService = new FundingRateIngestionService(limiter);

  const outcomes: SymbolOutcome[] = [];
  const t0 = Date.now();

  for (let i = 0; i < universe.length; i++) {
    const market = universe[i];
    // Requesting history from before the instrument existed just burns calls
    // on empty pages, and the gap detector would ask again on every re-run.
    const startTime = effectiveStart(market, requestedStart);
    const prefix = `[${String(i + 1).padStart(3)}/${universe.length}] ${market.symbol}`;

    const outcome: SymbolOutcome = {
      symbol: market.symbol,
      candleRows: 0,
      fundingRows: 0,
      error: null,
    };

    try {
      if (!skipCandles) {
        const res = await candleService.ingest(
          { exchange, symbol: market.symbol, timeframe, startTime, endTime },
          () => {},
        );
        outcome.candleRows = res.rowsInserted;
      }

      if (wantFunding) {
        const res = await fundingService.ingest(
          { exchange, symbol: market.symbol, startTime, endTime },
          () => {},
        );
        outcome.fundingRows = res.rowsInserted;
      }

      const elapsedMin = (Date.now() - t0) / 60_000;
      const rate = (i + 1) / Math.max(elapsedMin, 0.01);
      const etaMin = (universe.length - i - 1) / Math.max(rate, 0.01);
      console.log(
        `${prefix}: +${outcome.candleRows} bars` +
          (wantFunding ? `, +${outcome.fundingRows} funding` : "") +
          `  (eta ${etaMin.toFixed(0)}m)`,
      );
    } catch (err) {
      outcome.error = err instanceof Error ? err.message : String(err);
      // One dead or delisted symbol must not end a 500-symbol backfill.
      console.warn(`${prefix}: FAILED — ${outcome.error}`);
    }

    outcomes.push(outcome);
  }

  // ── Summary ───────────────────────────────────────────────────────────────

  const ok = outcomes.filter((o) => o.error === null);
  const failed = outcomes.filter((o) => o.error !== null);
  const totalBars = ok.reduce((s, o) => s + o.candleRows, 0);
  const totalFunding = ok.reduce((s, o) => s + o.fundingRows, 0);

  console.log("");
  console.log(`Done in ${((Date.now() - t0) / 60_000).toFixed(1)} min.`);
  console.log(`  ${ok.length}/${outcomes.length} symbols ingested`);
  console.log(`  ${totalBars.toLocaleString()} candle rows inserted`);
  if (wantFunding) console.log(`  ${totalFunding.toLocaleString()} funding rows inserted`);
  if (failed.length > 0) {
    console.log(`  ${failed.length} failed:`);
    for (const f of failed.slice(0, 20)) console.log(`    ${f.symbol}: ${f.error}`);
    if (failed.length > 20) console.log(`    … and ${failed.length - 20} more`);
  }
  console.log("");
}

/** Clamp the requested start to the instrument's listing date, when known. */
function effectiveStart(market: MarketInfo, requestedStart: Date): Date {
  if (!market.listedAt) return requestedStart;
  return market.listedAt > requestedStart ? market.listedAt : requestedStart;
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Backfill failed:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
