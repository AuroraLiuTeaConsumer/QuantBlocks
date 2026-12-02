import "../src/server/jobs/load-env";
import { getTimescalePool } from "../src/lib/market-data/storage/timescale.client";
async function check() {
  const pool = getTimescalePool();
  try {
    const r = await pool.query(
      "SELECT count(*)::int AS n FROM live_feeds WHERE heartbeat > now()-interval '30 seconds'",
    );
    if (r.rows[0].n !== 2) throw new Error("Market-data heartbeat missing");
  } finally {
    await pool.end();
  }
}
check().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
