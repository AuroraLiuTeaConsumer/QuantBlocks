/**
 * Train / test (in-sample / out-of-sample) backtesting.
 *
 * Why this exists: a backtester with a single scored window rewards tuning
 * parameters until the equity curve looks good, which is overfitting with a
 * flattering chart attached. Splitting the series lets you tune on the train
 * segment and then look at the test segment — ideally once — to see how much
 * of the edge survives on data the parameters never saw.
 *
 * Both segments are run as independent backtests, each starting flat with the
 * full initial capital, so their metrics are directly comparable. The test
 * segment is fed a warmup prefix of train bars so its indicators are primed
 * at the first scored bar; those bars are neither traded nor scored.
 */

import { runBacktest, DEFAULT_CONFIG } from "./backtest";
import type { BacktestConfig, BacktestResult, Candle } from "./backtest";
import type { StrategyGraph } from "../strategy/graphTypes";

/** Fraction of the series used for the in-sample (train) segment. */
export const DEFAULT_TRAIN_FRACTION = 0.7;

/**
 * Bars of train data replayed before the test segment purely to prime
 * indicator state. Comfortably longer than any lookback in the indicator
 * registry, and cheap — it is a few hundred synchronous engine steps.
 */
export const DEFAULT_WARMUP_BARS = 200;

/** Below this, a segment's metrics are noise rather than evidence. */
export const MIN_SEGMENT_BARS = 30;

export interface SplitSegment {
  label: "train" | "test";
  /** First scored bar of the segment. */
  startTime: string;
  /** Last scored bar of the segment. */
  endTime: string;
  /** Scored bars (excludes any warmup prefix). */
  barCount: number;
  /** Warmup bars replayed before the first scored bar. */
  warmupBars: number;
  result: BacktestResult;
}

export interface SplitBacktestResult {
  trainFraction: number;
  /** Index into the input candles where the test segment starts. */
  splitIndex: number;
  /** Timestamp of the first test bar. */
  splitTime: string;
  train: SplitSegment;
  test: SplitSegment;
}

export function splitIndexFor(
  candleCount: number,
  trainFraction: number = DEFAULT_TRAIN_FRACTION,
): number {
  return Math.floor(candleCount * trainFraction);
}

/** True when both segments would be long enough to mean anything. */
export function canSplit(
  candleCount: number,
  trainFraction: number = DEFAULT_TRAIN_FRACTION,
): boolean {
  const idx = splitIndexFor(candleCount, trainFraction);
  return idx >= MIN_SEGMENT_BARS && candleCount - idx >= MIN_SEGMENT_BARS;
}

export class InsufficientSplitDataError extends Error {
  constructor(
    readonly candleCount: number,
    readonly trainFraction: number,
  ) {
    super(
      `Need at least ${Math.ceil(MIN_SEGMENT_BARS / Math.min(trainFraction, 1 - trainFraction))} ` +
        `bars to split ${Math.round(trainFraction * 100)}/${Math.round((1 - trainFraction) * 100)} ` +
        `with ${MIN_SEGMENT_BARS} bars per segment — got ${candleCount}. ` +
        `Widen the date range or ingest more history.`,
    );
    this.name = "InsufficientSplitDataError";
  }
}

/**
 * Run the same graph twice: once on the leading `trainFraction` of the
 * candles, once on the remainder.
 *
 * @throws InsufficientSplitDataError when either segment would be too short.
 */
export function runSplitBacktest(
  graph: StrategyGraph,
  candles: Candle[],
  config: BacktestConfig = DEFAULT_CONFIG,
  trainFraction: number = DEFAULT_TRAIN_FRACTION,
): SplitBacktestResult {
  if (!canSplit(candles.length, trainFraction)) {
    throw new InsufficientSplitDataError(candles.length, trainFraction);
  }

  const splitIndex = splitIndexFor(candles.length, trainFraction);
  const warmupBars = Math.min(DEFAULT_WARMUP_BARS, splitIndex);

  const trainCandles = candles.slice(0, splitIndex);
  // Reach back into train data for warmup; those bars are primed, not scored.
  const testCandles = candles.slice(splitIndex - warmupBars);

  const train = runBacktest(graph, trainCandles, { ...config, warmupBars: 0 });
  const test = runBacktest(graph, testCandles, { ...config, warmupBars });

  return {
    trainFraction,
    splitIndex,
    splitTime: candles[splitIndex].time,
    train: {
      label: "train",
      startTime: trainCandles[0].time,
      endTime: trainCandles[trainCandles.length - 1].time,
      barCount: trainCandles.length,
      warmupBars: 0,
      result: train,
    },
    test: {
      label: "test",
      startTime: candles[splitIndex].time,
      endTime: candles[candles.length - 1].time,
      barCount: candles.length - splitIndex,
      warmupBars,
      result: test,
    },
  };
}
