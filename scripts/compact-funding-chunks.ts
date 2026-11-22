#!/usr/bin/env tsx
/**
 * Merge the funding_rates hypertable's 1-day chunks into 30-day chunks.
 *
 * Why this exists: migration 002 originally created funding_rates with
 * `chunk_time_interval => INTERVAL '1 day'`. Funding events are sparse, so
 * that produced thousands of nearly-empty chunks — and PostgreSQL takes a lock
 * per chunk, so a query spanning several years needs thousands of locks and
 * dies with "out of shared memory / increase max_locks_per_transaction".
 *
 * The migration now specifies 30 days, but `set_chunk_time_interval` only
 * affects chunks created from then on. This merges the existing ones.
 *
 *   npx tsx scripts/compact-funding-chunks.ts            # report only
 *   npx tsx scripts/compact-funding-chunks.ts --apply    # do it
 *
 * Safety: merging happens one calendar month at a time, so no single
 * transaction touches more chunks than the lock table allows. Row counts are
 * compared before and after and the script fails loudly if they differ.
 * Compression is dropped from affected chunks first (merge_chunks cannot merge
 * compressed chunks) and the compression policy re-compresses them later.
 */
import { loadEnv } from "./env";
loadEnv();

import { Pool } from "pg";

const apply = process.argv.includes("--apply");

async function main() {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });

  try {
    const before = await counts(pool);
    console.log("");
    console.log(`funding_rates: ${before.rows.toLocaleString()} rows in ${before.chunks} chunks`);

    if (before.chunks === 0) {
      console.log("Nothing to do.\n");
      return;
    }

    // Group existing chunks by the calendar month they start in. Anything with
    // one chunk in its month is already as merged as it is going to get.
    const groups = await pool.query<{ month: string; chunks: string[] }>(
      `SELECT to_char(date_trunc('month', range_start), 'YYYY-MM') AS month,
              array_agg(format('%I.%I', chunk_schema, chunk_name)
                        ORDER BY range_start) AS chunks
       FROM   timescaledb_information.chunks
       WHERE  hypertable_name = 'funding_rates'
       GROUP  BY 1
       HAVING count(*) > 1
       ORDER  BY 1`,
    );

    const total = groups.rows.reduce((s, g) => s + g.chunks.length, 0);
    console.log(
      `${groups.rows.length} months hold ${total} chunks that can be merged ` +
        `down to ${groups.rows.length}.`,
    );

    if (!apply) {
      console.log("\nDry run. Re-run with --apply to merge.\n");
      return;
    }

    console.log("");
    let merged = 0;

    for (const group of groups.rows) {
      // merge_chunks refuses compressed chunks, so decompress this month's
      // first. The compression policy will compress the merged chunk again on
      // its next run.
      for (const chunk of group.chunks) {
        try {
          await pool.query(`SELECT decompress_chunk($1, if_compressed => true)`, [chunk]);
        } catch (err) {
          console.warn(`  ${group.month}: decompress ${chunk} failed — ${msg(err)}`);
        }
      }

      try {
        await pool.query(`CALL merge_chunks($1::regclass[])`, [group.chunks]);
        merged += group.chunks.length;
        console.log(`  ${group.month}: merged ${group.chunks.length} chunks`);
      } catch (err) {
        console.warn(`  ${group.month}: merge failed — ${msg(err)}`);
      }
    }

    const after = await counts(pool);
    console.log("");
    console.log(
      `Done: ${before.chunks} → ${after.chunks} chunks (${merged} merged), ` +
        `${after.rows.toLocaleString()} rows.`,
    );

    if (after.rows !== before.rows) {
      console.error(
        `ROW COUNT CHANGED: ${before.rows.toLocaleString()} → ` +
          `${after.rows.toLocaleString()}. Merging must not lose or duplicate ` +
          `rows — re-ingest funding history before trusting a backtest.`,
      );
      process.exitCode = 1;
    }
    console.log("");
  } finally {
    await pool.end();
  }
}

async function counts(pool: Pool): Promise<{ rows: number; chunks: number }> {
  const chunkRes = await pool.query<{ chunks: string }>(
    `SELECT count(*)::text AS chunks
     FROM   timescaledb_information.chunks
     WHERE  hypertable_name = 'funding_rates'`,
  );

  return {
    rows: await exactRowCount(pool),
    chunks: Number(chunkRes.rows[0]?.chunks ?? 0),
  };
}

/**
 * Exact row count, taken one year at a time.
 *
 * `pg_class.reltuples` is a planner estimate that goes stale the moment rows
 * are written, and a freshly merged chunk reports a different estimate than
 * the chunks it replaced — so comparing estimates before and after would
 * routinely claim rows had appeared or vanished. A single unbounded
 * `count(*)` is not an option either: it locks every chunk, which is the
 * failure this script exists to fix. Year slices keep the lock count bounded
 * (365 chunks at the old interval) and the answer exact.
 */
async function exactRowCount(pool: Pool): Promise<number> {
  const bounds = await pool.query<{ first: Date | null; last: Date | null }>(
    `SELECT min(range_start) AS first, max(range_end) AS last
     FROM   timescaledb_information.chunks
     WHERE  hypertable_name = 'funding_rates'`,
  );
  const first = bounds.rows[0]?.first;
  const last = bounds.rows[0]?.last;
  if (!first || !last) return 0;

  let total = 0;
  for (
    let year = new Date(first).getUTCFullYear();
    year <= new Date(last).getUTCFullYear();
    year++
  ) {
    const res = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n
       FROM   funding_rates
       WHERE  funding_time >= $1 AND funding_time < $2`,
      [new Date(Date.UTC(year, 0, 1)), new Date(Date.UTC(year + 1, 0, 1))],
    );
    total += Number(res.rows[0]?.n ?? 0);
  }
  return total;
}

function msg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

main().catch((err) => {
  console.error("Compaction failed:", msg(err));
  process.exit(1);
});
