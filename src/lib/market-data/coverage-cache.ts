/**
 * Shared, self-refreshing snapshot of stored-history coverage.
 *
 * Coverage counts every stored row (millions of candles), which takes seconds
 * and grows with the database. The Markets page refreshes itself every 30 s,
 * so counting on every render kept the database and server busy for as long
 * as any tab stayed open. Instead one snapshot is shared per server process:
 * - the first request waits for the count;
 * - later requests get the snapshot at once, and a snapshot older than
 *   FRESH_MS starts one background recount for the next request;
 * - concurrent requests share a single in-flight count.
 * The snapshot carries `computedAt` so the page can say how old it is.
 */

import {
  getTimescaleRepo,
  type CandleCoverageSeries,
  type FundingRateCoverageSeries,
  type OpenInterestCoverageSeries,
  type LiquidationCoverageSeries,
  type LongShortRatioCoverageSeries,
} from "./storage/timescale.repo";

export const COVERAGE_FRESH_MS = 60_000;

export type CoverageSnapshot = {
  candles: CandleCoverageSeries[];
  funding: FundingRateCoverageSeries[];
  oi: OpenInterestCoverageSeries[];
  liq: LiquidationCoverageSeries[];
  ls: LongShortRatioCoverageSeries[];
  computedAt: Date;
};

type CacheState = { value?: CoverageSnapshot; inflight?: Promise<CoverageSnapshot> };

// Kept on globalThis so dev-server module reloads reuse the same snapshot.
const g = globalThis as typeof globalThis & { __qbCoverage?: CacheState };
const state: CacheState = (g.__qbCoverage ??= {});

async function compute(): Promise<CoverageSnapshot> {
  const repo = getTimescaleRepo();
  const [candles, funding, oi, liq, ls] = await Promise.all([
    repo.getCandleCoverage().catch(() => [] as CandleCoverageSeries[]),
    repo.getFundingRateCoverage().catch(() => [] as FundingRateCoverageSeries[]),
    repo.getOpenInterestCoverage().catch(() => [] as OpenInterestCoverageSeries[]),
    repo.getLiquidationCoverage().catch(() => [] as LiquidationCoverageSeries[]),
    repo.getLongShortRatioCoverage().catch(() => [] as LongShortRatioCoverageSeries[]),
  ]);
  return { candles, funding, oi, liq, ls, computedAt: new Date() };
}

function recount(): Promise<CoverageSnapshot> {
  state.inflight ??= compute()
    .then((value) => (state.value = value))
    .finally(() => {
      state.inflight = undefined;
    });
  return state.inflight;
}

export async function getCoverageSnapshot(now = Date.now()): Promise<CoverageSnapshot> {
  const value = state.value;
  if (!value) return recount();
  if (now - value.computedAt.getTime() > COVERAGE_FRESH_MS && !state.inflight) {
    recount().catch((e) => console.error("[coverage] background recount failed", e));
  }
  return value;
}

/** Test hook: forget the cached snapshot. */
export function resetCoverageCache() {
  state.value = undefined;
  state.inflight = undefined;
}
