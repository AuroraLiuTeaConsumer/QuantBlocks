#!/usr/bin/env tsx
/**
 * Print the tradable universe an exchange currently lists, ordered by 24 h
 * turnover, alongside what is already stored in TimescaleDB.
 *
 *   npx tsx scripts/discover-universe.ts
 *   npx tsx scripts/discover-universe.ts --exchange binance --minVolume 5000000
 *   npx tsx scripts/discover-universe.ts --timeframe 1d --json
 */
import { loadEnv } from "./env";
loadEnv();

import { discoverUniverse, loadStoredUniverse } from "../src/lib/market-data/universe";
import type { AssetClass } from "../src/lib/market-data/universe";
import type { Exchange, Timeframe } from "../src/lib/market-data/types";

function flag(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}
const has = (name: string) => process.argv.includes(`--${name}`);

async function main() {
  const exchange = flag("exchange", "binance") as Exchange;
  const timeframe = flag("timeframe", "1d") as Timeframe;
  const minVolume = Number(flag("minVolume", "0"));
  const maxSymbols = Number(flag("maxSymbols", "0")) || undefined;

  const assetClasses = flag("assetClasses", "crypto,unknown")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean) as AssetClass[];

  const markets = await discoverUniverse({
    exchange,
    quote: flag("quote", "USDT"),
    minQuoteVolume24h: minVolume,
    maxSymbols,
    assetClasses,
    includeDelisted: has("includeDelisted"),
  });

  const stored = await loadStoredUniverse({ exchange, timeframe }).catch(() => []);
  const storedBySymbol = new Map(stored.map((s) => [s.symbol, s]));

  if (has("json")) {
    console.log(JSON.stringify(markets, null, 2));
    return;
  }

  const header =
    `${exchange}: ${markets.length} linear perps [${assetClasses.join(", ")}]` +
    (minVolume > 0 ? ` with 24h turnover over $${(minVolume / 1e6).toFixed(1)}M` : "");
  console.log("\n" + header + "\n");
  console.log(
    "  " +
      "symbol".padEnd(22) +
      "24h turnover".padStart(14) +
      "  listed    " +
      `stored ${timeframe}`,
  );
  console.log("  " + "-".repeat(72));

  for (const m of markets) {
    const st = storedBySymbol.get(m.symbol);
    const vol = m.quoteVolume24h == null ? "n/a" : `$${(m.quoteVolume24h / 1e6).toFixed(1)}M`;
    const bars = st ? `${st.barCount} bars from ${st.firstBar.toISOString().slice(0, 10)}` : "-";
    const listed = m.listedAt ? m.listedAt.toISOString().slice(0, 10) : "n/a";
    console.log(
      "  " + m.symbol.padEnd(22) + vol.padStart(14) + "  " + listed.padEnd(12) + bars,
    );
  }

  const totalVol = markets.reduce((s, m) => s + (m.quoteVolume24h ?? 0), 0);
  console.log(
    `\n  ${markets.length} instruments, $${(totalVol / 1e9).toFixed(1)}B combined 24h turnover`,
  );
  console.log(`  ${storedBySymbol.size} already stored at ${timeframe}\n`);
}

main().catch((err) => {
  console.error("Discovery failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
