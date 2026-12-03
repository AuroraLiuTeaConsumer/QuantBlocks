import { portfolioWarmup } from "../strategy/cross-market/warmup";
import { createPortfolioStrategy, resolvePortfolio } from "../strategy/cross-market/create";
/**
 * Orchestration for a cross-market backtest: universe → panel → funding →
 * strategy → result.
 *
 * One code path, shared by the API route and the CLI, so a run reproduced from
 * the terminal is the same run the app recorded.
 */

import { loadPanel } from "./panel";
import type { Panel } from "./panel";
import {
  runCrossMarketBacktest,
  DEFAULT_CROSS_MARKET_CONFIG,
} from "./cross-market";
import type { CrossMarketResult } from "./cross-market";
import { loadStoredUniverse } from "../market-data/universe";
import { getTimescaleRepo } from "../market-data/storage/timescale.repo";
import { TIMEFRAME_MS } from "../market-data/types";
import type { Exchange, FundingRate, Timeframe } from "../market-data/types";
import {
  getCrossMarketStrategy,
  type CrossMarketStrategyKind,
} from "../strategy/cross-market/registry";

// ─── Request / result ────────────────────────────────────────────────────────

export interface CrossMarketRunRequest {
  accountRules?:import("../strategy/account-rules").AccountRules;
  exchange: Exchange;
  timeframe: Timeframe;
  startTime: Date;
  endTime: Date;
  strategy: CrossMarketStrategyKind;
  /** Strategy params as JSON; validated by the strategy definition. */
  params?: unknown;
  universe?: {
    /** Use exactly these symbols instead of everything stored. */
    symbols?: string[];
    /** Keep at most this many, most bars first. */
    maxSymbols?: number;
    /** Minimum stored bars inside the window. Default 120. */
    minBars?: number;
    /** Minimum within-lifetime coverage. Default 0.9. */
    minCoverage?: number;
  };
  initialCapital?: number;
  feeBps?: number;
  slippageBps?: number;
  /**
   * Charge perp funding on every open position. Default true: a levered
   * long/short perp book pays or receives funding every eight hours, and
   * leaving it out overstates a market-neutral strategy's return by whatever
   * the carry happened to be.
   */
  includeFunding?: boolean;
}

export interface UniverseMeta {
  requested: number;
  included: number;
  excluded: Array<{ symbol: string; reason: string }>;
  /** Symbols in the panel, for the run record. */
  symbols: string[];
}

export interface PanelMeta {
  exchange: Exchange;
  timeframe: Timeframe;
  barCount: number;
  firstBar: string;
  lastBar: string;
  /** Mean instruments with a bar per slot, across the panel. */
  meanBreadth: number;
  fundingSymbols: number;
  fundingEvents: number;
}

export interface CrossMarketRunOutcome {
  result: CrossMarketResult;
  panel: Panel;
  panelMeta: PanelMeta;
  universeMeta: UniverseMeta;
  strategyKind: CrossMarketStrategyKind;
  params: Record<string, unknown>;
  /**
   * Wall-clock milliseconds per phase. A cross-market run reads hundreds of
   * thousands of rows and estimates thousands of betas, so when one is slow it
   * matters which part was slow — the timings are recorded rather than guessed
   * at later.
   */
  timings: {
    universeMs: number;
    panelMs: number;
    fundingMs: number;
    simulationMs: number;
    totalMs: number;
  };
}

// ─── Runner ──────────────────────────────────────────────────────────────────

export async function runCrossMarket(
  req: CrossMarketRunRequest,
): Promise<CrossMarketRunOutcome> {
  const definition = getCrossMarketStrategy(req.strategy);
  const params = definition.parseParams(req.params);

  const t0 = Date.now();

  // ── 1. Universe: what is actually stored for this window ────────────────
  const minBars = req.universe?.minBars ?? 120;
  const stored = await loadStoredUniverse({
    exchange: req.exchange,
    timeframe: req.timeframe,
    symbols: req.universe?.symbols,
    minBars,
    endsAfter: undefined,
  });

  if (stored.length === 0) {
    throw new Error(
      `No stored ${req.timeframe} series for ${req.exchange} with at least ${minBars} bars. ` +
        `Backfill first: npx tsx scripts/ingest-universe.ts --timeframe ${req.timeframe}`,
    );
  }

  const selected =
    req.universe?.maxSymbols != null
      ? stored.slice(0, req.universe.maxSymbols)
      : stored;

  const tUniverse = Date.now();

  // ── 2. Panel ─────────────────────────────────────────────────────────────
  const resolved = await resolvePortfolio(req.strategy, params);
  const tfMs = TIMEFRAME_MS[req.timeframe];
  const firstSlot = Math.ceil(req.startTime.getTime() / tfMs) * tfMs;
  const lookback = portfolioWarmup(resolved.kind, resolved.params, minBars);
  const historyFrom = new Date(firstSlot - lookback * tfMs);
  const query = {
    exchange: req.exchange, symbols: selected.map(s => s.symbol), timeframe: req.timeframe,
    minBars, minCoverage: req.universe?.minCoverage ?? 0.9,
  };
  // Freeze eligibility at the first scored bar, just as paper trading does.
  const opening = await loadPanel({...query, startTime: historyFrom, endTime: new Date(firstSlot + tfMs)});
  const minimum = Number(resolved.params.minUniverseSize ?? (resolved.kind === "betting-against-beta" ? 20 : 2));
  const warmed = opening.panel.symbols.length >= minimum &&
    opening.panel.symbols.some(s => opening.panel.series[s].bars[lookback]);
  // Historical research can also begin before any listing has warmup history.
  // In that case retain the existing full-window universe and in-window warmup.
  const { panel, excluded } = warmed ? {
    panel: (await loadPanel({...query, symbols: opening.panel.symbols, startTime: historyFrom,
      endTime:req.endTime, minBars:0, minCoverage:0})).panel, excluded:opening.excluded
  } : await loadPanel({...query, startTime:req.startTime, endTime:req.endTime});

  if (panel.symbols.length === 0) {
    throw new Error(
      `Every candidate symbol was excluded from the panel. ` +
        `Widen the date range or lower minBars / minCoverage.`,
    );
  }

  const tPanel = Date.now();

  // ── 3. Funding ───────────────────────────────────────────────────────────
  const includeFunding = req.includeFunding ?? true;
  const funding = includeFunding
    ? await loadFunding(req.exchange, panel.symbols, req.startTime, req.endTime)
    : { rates: {}, error: null };
  const fundingRates = funding.rates;
  const fundingEvents = Object.values(fundingRates).reduce((s, a) => s + a.length, 0);

  const tFunding = Date.now();

  // ── 4. Run ───────────────────────────────────────────────────────────────
  const strategy = await createPortfolioStrategy(resolved.kind, panel, resolved.params);
  const result = runCrossMarketBacktest(strategy, panel, {
    ...DEFAULT_CROSS_MARKET_CONFIG,
    accountRules:req.accountRules,
    ...(warmed ? {startIndex:lookback, retireMissing:false} : {}),
    initialCapital: req.initialCapital ?? DEFAULT_CROSS_MARKET_CONFIG.initialCapital,
    feeBps: req.feeBps ?? DEFAULT_CROSS_MARKET_CONFIG.feeBps,
    slippageBps: req.slippageBps ?? DEFAULT_CROSS_MARKET_CONFIG.slippageBps,
    fundingRates,
  });

  // A failed funding read is a caveat on the result, so it travels with the
  // result instead of only reaching the server log.
  if (funding.error) result.warnings.unshift(funding.error);

  const tDone = Date.now();

  return {
    result,
    panel,
    panelMeta: {
      exchange: req.exchange,
      timeframe: req.timeframe,
      barCount: panel.timeline.length,
      firstBar: panel.timeline[0],
      lastBar: panel.timeline[panel.timeline.length - 1],
      meanBreadth: meanBreadth(panel),
      fundingSymbols: Object.keys(fundingRates).length,
      fundingEvents,
    },
    universeMeta: {
      requested: selected.length,
      included: panel.symbols.length,
      excluded,
      symbols: panel.symbols,
    },
    strategyKind: req.strategy,
    params,
    timings: {
      universeMs: tUniverse - t0,
      panelMs: tPanel - tUniverse,
      fundingMs: tFunding - tPanel,
      simulationMs: tDone - tFunding,
      totalMs: tDone - t0,
    },
  };
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Load funding history for every panel symbol in one query.
 *
 * Per-symbol queries were the first version and were far too slow: the
 * funding_rates hypertable is finely partitioned, so each query plans across
 * every chunk in the range, and 500 of them turn a seconds-long read into
 * minutes.
 *
 * Returns the error rather than swallowing it. Funding is an adjustment, not
 * the signal, so a run can proceed without it — but silently reporting a
 * market-neutral strategy's return with the carry missing, and no indication
 * why, is how a backtest misleads.
 */
async function loadFunding(
  exchange: Exchange,
  symbols: string[],
  startTime: Date,
  endTime: Date,
): Promise<{ rates: Record<string, FundingRate[]>; error: string | null }> {
  const repo = getTimescaleRepo();
  const out: Record<string, FundingRate[]> = {};

  try {
    const rows = await repo.queryFundingRatesMulti({
      exchange,
      symbols,
      startTime,
      endTime,
    });
    for (const row of rows) {
      (out[row.symbol] ??= []).push(row);
    }
    return { rates: out, error: null };
  } catch (err) {
    return {
      rates: {},
      error: `Funding history could not be read (${
        err instanceof Error ? err.message : String(err)
      }); this run charges no funding.`,
    };
  }
}

/** Mean number of instruments quoted per slot. */
function meanBreadth(panel: Panel): number {
  if (panel.timeline.length === 0) return 0;
  let total = 0;
  for (const symbol of panel.symbols) total += panel.series[symbol].barCount;
  return Math.round((total / panel.timeline.length) * 10) / 10;
}

/** Bars per year at this timeframe — used for annualising reported figures. */
export function barsPerYear(timeframe: Timeframe): number {
  return (365 * 24 * 3_600_000) / TIMEFRAME_MS[timeframe];
}
