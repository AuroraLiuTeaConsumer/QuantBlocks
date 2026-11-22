#!/usr/bin/env tsx
/**
 * Run a cross-market backtest from the terminal and print a research summary.
 *
 *   npx tsx scripts/run-cross-market.ts
 *   npx tsx scripts/run-cross-market.ts --from 2021-01-01 --to 2026-11-01
 *   npx tsx scripts/run-cross-market.ts --rebalanceEvery 5 --maxGrossLeverage 3
 *   npx tsx scripts/run-cross-market.ts --noFunding --feeBps 0 --slippageBps 0
 *   npx tsx scripts/run-cross-market.ts --rebalances 8
 */
import { loadEnv } from "./env";
loadEnv();

import { runCrossMarket } from "../src/lib/backtest/cross-market-runner";
import type { Exchange, Timeframe } from "../src/lib/market-data/types";
import type { CrossMarketStrategyKind } from "../src/lib/strategy/cross-market/registry";

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const has = (name: string) => process.argv.includes(`--${name}`);
const num = (name: string, fallback: number) => Number(flag(name, String(fallback)));

async function main() {
  const exchange = flag("exchange", "binance") as Exchange;
  const timeframe = flag("timeframe", "1d") as Timeframe;
  const strategy = flag("strategy", "betting-against-beta") as CrossMarketStrategyKind;
  const startTime = new Date(flag("from", "2020-01-01") + "T00:00:00Z");
  const endTime = new Date(flag("to", new Date().toISOString().slice(0, 10)) + "T00:00:00Z");

  const t0 = Date.now();
  const outcome = await runCrossMarket({
    exchange,
    timeframe,
    startTime,
    endTime,
    strategy,
    params: {
      rebalanceEvery: num("rebalanceEvery", 20),
      minUniverseSize: num("minUniverseSize", 20),
      minDollarVolume: num("minDollarVolume", 1_000_000),
      maxGrossLeverage: num("maxGrossLeverage", 4),
      maxWeightPerAsset: num("maxWeightPerAsset", 0.15),
      beta: {
        volWindow: num("volWindow", 365),
        corrWindow: num("corrWindow", 365),
        corrOverlap: num("corrOverlap", 3),
        shrinkage: num("shrinkage", 0.6),
        minObservations: num("minObservations", 120),
      },
    },
    universe: {
      minBars: num("minBars", 120),
      minCoverage: num("minCoverage", 0.9),
      maxSymbols: num("maxSymbols", 0) || undefined,
    },
    initialCapital: num("initialCapital", 100_000),
    feeBps: num("feeBps", 5),
    slippageBps: num("slippageBps", 10),
    includeFunding: !has("noFunding"),
  });

  const { result, panelMeta, universeMeta, params } = outcome;
  const m = result.metrics;

  const line = (label: string, value: string) =>
    console.log("  " + label.padEnd(26) + value);

  console.log("");
  console.log(`${outcome.strategyKind} — ${exchange} ${timeframe}`);
  console.log("=".repeat(64));
  console.log("");
  console.log("Data");
  line("panel", `${panelMeta.barCount} bars, ${panelMeta.firstBar.slice(0, 10)} to ${panelMeta.lastBar.slice(0, 10)}`);
  line("universe", `${universeMeta.included} of ${universeMeta.requested} candidates`);
  line("mean breadth", `${panelMeta.meanBreadth} instruments quoted per bar`);
  line("funding", `${panelMeta.fundingEvents.toLocaleString()} events across ${panelMeta.fundingSymbols} symbols`);
  line("scored window", `${result.scoredFrom.slice(0, 10)} to ${result.scoredTo.slice(0, 10)} (${result.barCount} bars)`);
  console.log("");
  console.log("Performance");
  line("total return", `${m.totalReturnPct.toFixed(2)}%`);
  line("net PnL", `$${m.netPnl.toLocaleString()}`);
  line("Sharpe (annualised)", m.sharpe.toFixed(2));
  line("Sortino", m.sortino.toFixed(2));
  line("Calmar", m.calmar.toFixed(2));
  line("max drawdown", `${m.maxDrawdownPct.toFixed(2)}%`);
  line("benchmark (EW universe)", `${m.benchmarkReturnPct.toFixed(2)}%`);
  console.log("");
  console.log("Book");
  line("mean gross leverage", `${result.exposure.meanGrossLeverage.toFixed(2)}x`);
  line("max gross leverage", `${result.exposure.maxGrossLeverage.toFixed(2)}x`);
  line("mean net exposure", `${(result.exposure.meanNetExposure * 100).toFixed(1)}% of equity`);
  line("mean positions held", result.exposure.meanPositionCount.toFixed(0));
  line("rebalances", String(result.rebalances.length));
  line("mean turnover", `${(result.costs.meanTurnover * 100).toFixed(1)}% of equity`);
  console.log("");
  console.log("Costs");
  line("fees", `$${result.costs.feesPaid.toLocaleString()}`);
  line("funding", `$${result.costs.fundingPaid.toLocaleString()} (positive = paid)`);
  line("position episodes", String(result.trades.length));
  line("win rate", `${(m.winRate * 100).toFixed(1)}%`);

  // ── Sample rebalances: what the sort actually picked ──────────────────────
  const sampleCount = num("rebalances", 3);
  if (sampleCount > 0 && result.rebalances.length > 0) {
    console.log("");
    console.log(`Rebalance detail (${sampleCount} sampled)`);
    const step = Math.max(1, Math.floor(result.rebalances.length / sampleCount));
    for (let i = 0; i < result.rebalances.length; i += step) {
      const r = result.rebalances[i];
      const d = r.diagnostics as Record<string, unknown> | undefined;
      if (!d) continue;
      console.log("");
      console.log(`  ${r.time.slice(0, 10)}  equity $${r.equityBefore.toLocaleString()}  turnover ${(r.turnover * 100).toFixed(0)}%`);
      console.log(
        `    universe ${d.universeSize}  betas ${fmt(d.minBeta)} / ${fmt(d.medianBeta)} / ${fmt(d.maxBeta)}  ` +
          `legs ${fmt(d.longLegBeta)} vs ${fmt(d.shortLegBeta)}`,
      );
      console.log(
        `    leverage ${fmt(d.longLeverage)}x long / ${fmt(d.shortLeverage)}x short  ` +
          `gross ${fmt(d.grossLeverage)}x  portfolio beta ${fmt(d.portfolioBeta)}` +
          (d.leverageCapped ? "  [capped]" : ""),
      );
      const longs = (d.topLongs ?? []) as Array<{ symbol: string; beta: number; weight: number }>;
      const shorts = (d.topShorts ?? []) as Array<{ symbol: string; beta: number; weight: number }>;
      console.log(
        "    long : " +
          longs.map((x) => `${x.symbol.split("/")[0]} b=${x.beta.toFixed(2)} w=${(x.weight * 100).toFixed(1)}%`).join("  "),
      );
      console.log(
        "    short: " +
          shorts.map((x) => `${x.symbol.split("/")[0]} b=${x.beta.toFixed(2)} w=${(x.weight * 100).toFixed(1)}%`).join("  "),
      );
    }
  }

  // ── Attribution ──────────────────────────────────────────────────────────
  if (result.attribution.length > 0) {
    console.log("");
    console.log("Top / bottom contributors (realised PnL net of fees)");
    const top = result.attribution.slice(0, 5);
    const bottom = result.attribution.slice(-5).reverse();
    for (const a of top) {
      console.log(
        `  +  ${a.symbol.split("/")[0].padEnd(14)} $${a.realizedPnl.toFixed(0).padStart(10)}  ` +
          `fees $${a.feesPaid.toFixed(0)}  funding $${a.fundingPaid.toFixed(0)}  ${a.episodes} episodes`,
      );
    }
    for (const a of bottom) {
      console.log(
        `  -  ${a.symbol.split("/")[0].padEnd(14)} $${a.realizedPnl.toFixed(0).padStart(10)}  ` +
          `fees $${a.feesPaid.toFixed(0)}  funding $${a.fundingPaid.toFixed(0)}  ${a.episodes} episodes`,
      );
    }
  }

  if (result.warnings.length > 0) {
    console.log("");
    console.log(`Warnings (${result.warnings.length}, first 5)`);
    for (const w of result.warnings.slice(0, 5)) console.log(`  ${w}`);
  }

  if (has("verbose")) {
    console.log("");
    console.log("Params");
    console.log(JSON.stringify(params, null, 2));
    console.log("");
    console.log(`Excluded from panel (${universeMeta.excluded.length}):`);
    for (const e of universeMeta.excluded.slice(0, 30)) {
      console.log(`  ${e.symbol}: ${e.reason}`);
    }
  }

  console.log("");
  const tm = outcome.timings;
  console.log(
    `timings: universe ${tm.universeMs}ms · panel ${tm.panelMs}ms · ` +
      `funding ${tm.fundingMs}ms · simulation ${tm.simulationMs}ms`,
  );
  console.log(`(${((Date.now() - t0) / 1000).toFixed(1)}s total)`);
  console.log("");
}

function fmt(v: unknown): string {
  return typeof v === "number" ? v.toFixed(2) : String(v ?? "n/a");
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("\nRun failed:", err instanceof Error ? err.message : err);
    if (err instanceof Error && err.stack) console.error(err.stack.split("\n").slice(1, 4).join("\n"));
    process.exit(1);
  });
