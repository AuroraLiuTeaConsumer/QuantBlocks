/**
 * Binance options recorder.
 *
 *   npm run options:record            # record now, then every hour (5 min past)
 *   npm run options:record -- --once  # one pass, then exit
 *
 * Binance deletes all data for an option when it expires, so this is the only
 * source of option history in QuantBlocks. Requires `npm run setup:timescale`
 * (migration 007_options.sql); the job applies that migration itself too.
 */
import "./load-env";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { getTimescalePool } from "../../lib/market-data/storage/timescale.client";
import { recordOptionsOnce } from "../../lib/market-data/options-recorder";

const once = process.argv.includes("--once");
const controller = new AbortController();
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => controller.abort());

function sleep(ms: number) {
  return new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    controller.signal.addEventListener("abort", () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

async function pass() {
  const started = Date.now();
  try {
    const stats = await recordOptionsOnce({ signal: controller.signal, log: (l) => console.log(`[options] ${l}`) });
    console.log(`[options] pass done in ${Math.round((Date.now() - started) / 1000)}s` +
      (stats.failed.length ? `; ${stats.failed.length} contracts failed (first: ${stats.failed[0].symbol}: ${stats.failed[0].error})` : ""));
    return true;
  } catch (e) {
    console.error(`[options] pass failed: ${e instanceof Error ? e.message : e}`);
    return false;
  }
}

async function main() {
  await getTimescalePool().query(await readFile(path.join(process.cwd(), "db/migrations/timescale/007_options.sql"), "utf8"));
  if (once) {
    const ok = await pass();
    await getTimescalePool().end();
    process.exit(ok ? 0 : 1);
  }
  while (!controller.signal.aborted) {
    await pass();
    const hour = 3_600_000;
    const next = Math.floor(Date.now() / hour) * hour + hour + 5 * 60_000;
    await sleep(next - Date.now());
  }
  await getTimescalePool().end();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
