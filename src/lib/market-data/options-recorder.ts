/**
 * One recording pass over Binance options:
 *   1. contract terms for everything listed
 *   2. a snapshot of mark / IV / greeks / index (Binance keeps no history of these)
 *   3. hourly mark-price candles since the last stored candle (since listing on first sight)
 *   4. settlement prices for contracts that expired recently
 *
 * Binance deletes an option's data at expiry, so whatever this does not copy
 * while the contract is listed is lost. Errors for single contracts are
 * counted and reported, never hidden; the pass fails if too many contracts fail.
 */
import {
  fetchMarkCandles, fetchSettlementPrice, optionContracts, optionMarks, settlementResult, underlyingIndex,
  OptionsHttpError, UNKNOWN_SYMBOL_CODE, _resetOptionsClient, setOptionsWeightBudget,
} from "./binance-options";
import * as store from "./options-store";

export type RecordStats = { contracts: number; marks: number; candles: number; settled: number; failed: Array<{ symbol: string; error: string }> };

export async function recordOptionsOnce(opts: { log?: (line: string) => void; signal?: AbortSignal; now?: () => Date } = {}): Promise<RecordStats> {
  const log = opts.log ?? (() => undefined);
  const now = opts.now ?? (() => new Date());
  const startedAt = now();
  const stats: RecordStats = { contracts: 0, marks: 0, candles: 0, settled: 0, failed: [] };
  _resetOptionsClient(); // fresh listing and marks for every pass
  setOptionsWeightBudget(200, 70_000); // leave Binance weight for the web app; wait out the minute
  await store.startRun(startedAt);
  try {
    const contracts = await optionContracts();
    await store.upsertContracts(contracts, startedAt);
    stats.contracts = contracts.length;
    log(`contracts: ${contracts.length}`);

    // Snapshot at the start of the hour, so passes line up hour by hour.
    const hour = new Date(Math.floor(startedAt.getTime() / 3_600_000) * 3_600_000);
    const marks = await optionMarks(0);
    const underlyingOf = new Map(contracts.map((c) => [c.symbol, c.underlying]));
    const indexes = new Map<string, number | null>();
    for (const u of new Set(contracts.map((c) => c.underlying))) {
      indexes.set(u, await underlyingIndex(u).catch(() => null));
    }
    stats.marks = await store.insertMarks(hour, [...marks.values()], (s) => indexes.get(underlyingOf.get(s) ?? "") ?? null);
    log(`marks: ${stats.marks}`);

    const latest = await store.latestCandleTimes("1h");
    const listed = contracts.filter((c) => c.expiry > startedAt.getTime());
    for (const [i, c] of listed.entries()) {
      if (opts.signal?.aborted) throw new Error("Recording stopped.");
      const last = latest.get(c.symbol);
      try {
        // Re-read the last stored candle: it may have been incomplete.
        const candles = await fetchMarkCandles(c.symbol, "1h", { startTime: last != null ? last * 1000 : 0, maxBars: 100_000 });
        if (candles.length) stats.candles += await store.insertMarkCandles(c.symbol, "1h", candles);
      } catch (e) {
        if (e instanceof OptionsHttpError && e.code === UNKNOWN_SYMBOL_CODE) continue; // expired during the pass
        stats.failed.push({ symbol: c.symbol, error: e instanceof Error ? e.message : String(e) });
        if (stats.failed.length > 25) throw new Error(`Too many contracts failed (${stats.failed.length}); last: ${stats.failed.at(-1)?.error}`);
      }
      if ((i + 1) % 200 === 0) log(`candles: ${i + 1}/${listed.length} contracts, ${stats.candles} rows`);
    }
    log(`candles: ${stats.candles} rows for ${listed.length} contracts`);

    const expired = await store.unsettledExpired(startedAt);
    const groups = new Map<string, typeof expired>();
    for (const c of expired) {
      const key = `${c.underlying}|${new Date(c.expiry).getTime()}`;
      groups.set(key, [...(groups.get(key) ?? []), c]);
    }
    for (const [key, group] of groups) {
      const [underlying, expiry] = key.split("|");
      const price = await fetchSettlementPrice(underlying, Number(expiry)).catch(() => null);
      if (price == null) continue; // not published yet; retried next pass
      for (const c of group) {
        await store.setSettlement(c.symbol, price, settlementResult(c.side, c.strike, price));
        stats.settled += 1;
      }
    }
    log(`settled: ${stats.settled}`);

    const error = stats.failed.length ? `${stats.failed.length} contracts failed: ${stats.failed.slice(0, 3).map((f) => `${f.symbol} (${f.error})`).join("; ")}` : null;
    await store.finishRun(startedAt, { ...stats, error });
    return stats;
  } catch (e) {
    await store.finishRun(startedAt, { ...stats, error: e instanceof Error ? e.message : String(e) }).catch(() => undefined);
    throw e;
  }
}
