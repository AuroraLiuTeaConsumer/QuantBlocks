/**
 * Panel loader — the multi-symbol equivalent of BacktestDataLoader.
 *
 * A single-instrument backtest needs one array of candles. A cross-market
 * strategy has to compare instruments *at the same instant*, so what it needs
 * is a panel: one shared timeline, and for every symbol either a bar at each
 * slot or an explicit hole.
 *
 * Two things this must get right, because both are silent sources of fake
 * performance:
 *
 *   1. Alignment. The timeline is a regular grid derived from the timeframe,
 *      not the union of whatever timestamps happen to be stored. Zipping
 *      per-symbol arrays by index instead would line up bar 500 of a coin
 *      listed in 2021 with bar 500 of a coin listed in 2024 — two different
 *      dates — and every cross-sectional comparison after that is nonsense.
 *
 *   2. Holes stay holes. A missing bar is `null`, never the previous close
 *      carried forward. Forward-filling a halted or not-yet-listed instrument
 *      invents a zero-return, zero-volatility observation, which a beta sort
 *      reads as a wonderfully low-beta asset and loads up on.
 *
 * Listing dates are part of the data, not a defect: an instrument that starts
 * mid-panel has leading nulls, and `firstBarIndex` tells a strategy when it
 * became investable.
 */

import { getTimescaleRepo } from "../market-data/storage/timescale.repo";
import { TIMEFRAME_MS } from "../market-data/types";
import type { Candle as StoredCandle, Exchange, Timeframe } from "../market-data/types";
import type { Candle } from "./backtest";

// ─── Types ───────────────────────────────────────────────────────────────────

/** One instrument's bars, aligned 1:1 with the panel timeline. */
export interface PanelSeries {
  symbol: string;
  /** `bars[i]` is the bar whose open_time is `timeline[i]`, or null if absent. */
  bars: (Candle | null)[];
  /** Index of the first non-null bar; -1 when the series is empty. */
  firstBarIndex: number;
  /** Index of the last non-null bar; -1 when the series is empty. */
  lastBarIndex: number;
  /** Non-null bars present, as a fraction of the slots from first to last. */
  coverage: number;
  barCount: number;
}

export interface Panel {
  exchange: Exchange;
  timeframe: Timeframe;
  timeframeMs: number;
  /** ISO timestamps of every slot, ascending, evenly spaced by timeframeMs. */
  timeline: string[];
  /** Symbols in the panel, in load order. */
  symbols: string[];
  series: Record<string, PanelSeries>;
}

export interface PanelQuery {
  exchange: Exchange;
  symbols: string[];
  timeframe: Timeframe;
  startTime: Date;
  endTime: Date;
  /**
   * Drop a symbol with fewer than this many bars. A series too short to
   * estimate anything on only adds noise to a cross-section.
   */
  minBars?: number;
  /**
   * Drop a symbol whose coverage between its own first and last bar is below
   * this fraction. Gaps inside a live series mean missed exchange data; gaps
   * before listing do not count against it.
   */
  minCoverage?: number;
}

export interface PanelLoadResult {
  panel: Panel;
  /** Symbols that were requested but did not survive the filters, with why. */
  excluded: Array<{ symbol: string; reason: string }>;
}

// ─── Loader ──────────────────────────────────────────────────────────────────

/**
 * Build an aligned panel from TimescaleDB.
 *
 * Returns every symbol that passes `minBars` / `minCoverage`, including ones
 * that stop part-way through the window (delisted) or start part-way in
 * (listed later). Both are real states of the market and a backtest that
 * excludes them is reporting on a universe that could not have been traded.
 */
export async function loadPanel(query: PanelQuery): Promise<PanelLoadResult> {
  const { exchange, symbols, timeframe, startTime, endTime } = query;
  const tfMs = TIMEFRAME_MS[timeframe];
  const minBars = query.minBars ?? 1;
  const minCoverage = query.minCoverage ?? 0;

  const timeline = buildTimeline(startTime, endTime, tfMs);
  const indexOfTime = new Map<number, number>();
  for (let i = 0; i < timeline.length; i++) indexOfTime.set(timeline[i], i);

  const rows =
    timeline.length === 0
      ? []
      : await getTimescaleRepo().queryCandlesMulti({
          exchange,
          symbols,
          timeframe,
          startTime: new Date(timeline[0]),
          endTime: new Date(timeline[timeline.length - 1] + tfMs),
        });

  // Bucket rows by symbol into the aligned grid.
  const bySymbol = new Map<string, (Candle | null)[]>();
  for (const symbol of symbols) bySymbol.set(symbol, new Array(timeline.length).fill(null));

  for (const row of rows) {
    const slot = indexOfTime.get(row.openTime.getTime());
    if (slot === undefined) continue; // off-grid timestamp (finer timeframe stored)
    const arr = bySymbol.get(row.symbol);
    if (!arr) continue;
    arr[slot] = toBacktestCandle(row);
  }

  const series: Record<string, PanelSeries> = {};
  const kept: string[] = [];
  const excluded: Array<{ symbol: string; reason: string }> = [];

  for (const symbol of symbols) {
    const bars = bySymbol.get(symbol)!;
    const s = summarise(symbol, bars);

    if (s.barCount < minBars) {
      excluded.push({
        symbol,
        reason: `only ${s.barCount} bars stored (minimum ${minBars})`,
      });
      continue;
    }
    if (s.coverage < minCoverage) {
      excluded.push({
        symbol,
        reason:
          `${(s.coverage * 100).toFixed(1)}% coverage between first and last bar ` +
          `(minimum ${(minCoverage * 100).toFixed(0)}%)`,
      });
      continue;
    }

    series[symbol] = s;
    kept.push(symbol);
  }

  return {
    panel: {
      exchange,
      timeframe,
      timeframeMs: tfMs,
      timeline: timeline.map((ms) => new Date(ms).toISOString()),
      symbols: kept,
      series,
    },
    excluded,
  };
}

// ─── Panel helpers ───────────────────────────────────────────────────────────

/** Close price at slot `i`, or null when the instrument has no bar there. */
export function closeAt(panel: Panel, symbol: string, i: number): number | null {
  const bar = panel.series[symbol]?.bars[i];
  return bar ? bar.close : null;
}

/**
 * Simple return of `symbol` from slot `i-1` to slot `i`, or null when either
 * bar is missing. Never synthesised across a hole: a return spanning a gap of
 * unknown length is not a one-period return.
 */
export function returnAt(panel: Panel, symbol: string, i: number): number | null {
  if (i <= 0) return null;
  const prev = closeAt(panel, symbol, i - 1);
  const curr = closeAt(panel, symbol, i);
  if (prev == null || curr == null || prev <= 0) return null;
  return curr / prev - 1;
}

/**
 * Equal-weight return of the panel at slot `i`: the cross-sectional mean of
 * every instrument that has a return there.
 *
 * This is the market proxy a crypto cross-sectional study wants. A single-coin
 * proxy (BTC) makes "beta" mean "beta to BTC", which for a BAB sort mostly
 * ranks how alt-like a coin is; a turnover-weighted index would be dominated
 * by BTC and ETH to the same effect. `minAssets` guards the early panel, where
 * an "index" of two coins is not a market.
 */
export function equalWeightMarketReturns(
  panel: Panel,
  minAssets = 5,
): (number | null)[] {
  const out: (number | null)[] = new Array(panel.timeline.length).fill(null);

  for (let i = 1; i < panel.timeline.length; i++) {
    let sum = 0;
    let n = 0;
    for (const symbol of panel.symbols) {
      const r = returnAt(panel, symbol, i);
      if (r == null) continue;
      sum += r;
      n++;
    }
    out[i] = n >= minAssets ? sum / n : null;
  }

  return out;
}

/**
 * Compound a return series into a price index starting at `base`.
 *
 * Used as the buy-and-hold benchmark for a cross-market run: the question
 * "did this strategy beat holding the universe?" needs the universe itself as
 * a price series, and a missing return compounds as a flat period rather than
 * breaking the index.
 */
export function indexFromReturns(
  panel: Panel,
  returns: (number | null)[],
  base = 100,
): Candle[] {
  const out: Candle[] = [];
  let level = base;

  for (let i = 0; i < panel.timeline.length; i++) {
    const r = returns[i];
    if (r != null && Number.isFinite(r)) level *= 1 + r;
    out.push({
      time: panel.timeline[i],
      open: level,
      high: level,
      low: level,
      close: level,
      volume: 0,
    });
  }

  return out;
}

// ─── Internals ───────────────────────────────────────────────────────────────

/** Regular grid of aligned open times covering [startTime, endTime). */
function buildTimeline(startTime: Date, endTime: Date, tfMs: number): number[] {
  const first = Math.ceil(startTime.getTime() / tfMs) * tfMs;
  const out: number[] = [];
  for (let ts = first; ts < endTime.getTime(); ts += tfMs) out.push(ts);
  return out;
}

function summarise(symbol: string, bars: (Candle | null)[]): PanelSeries {
  let firstBarIndex = -1;
  let lastBarIndex = -1;
  let barCount = 0;

  for (let i = 0; i < bars.length; i++) {
    if (bars[i] == null) continue;
    if (firstBarIndex === -1) firstBarIndex = i;
    lastBarIndex = i;
    barCount++;
  }

  // Coverage is measured over the instrument's own lifetime inside the window,
  // so a coin listed last month is not penalised for not existing in 2021.
  const span = firstBarIndex === -1 ? 0 : lastBarIndex - firstBarIndex + 1;
  const coverage = span > 0 ? barCount / span : 0;

  return { symbol, bars, firstBarIndex, lastBarIndex, coverage, barCount };
}

function toBacktestCandle(c: StoredCandle): Candle {
  return {
    time: c.openTime.toISOString(),
    open: c.open,
    high: c.high,
    low: c.low,
    close: c.close,
    volume: c.volume,
  };
}
