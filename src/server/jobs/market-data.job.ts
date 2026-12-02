import "./load-env";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { LiveCollector } from "../../lib/market-data/live/collector";
import { getTimescalePool } from "../../lib/market-data/storage/timescale.client";

async function main() {
  // Only the additive operational tables; existing history is untouched.
  await getTimescalePool().query(
    await readFile(
      path.join(process.cwd(), "db/migrations/timescale/006_live_market_data.sql"),
      "utf8",
    ),
  );
  const collector = new LiveCollector();
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => collector.stop());
  try {
    await collector.run();
  } finally {
    await getTimescalePool().end();
  }
}
main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
