import { MAINTENANCE_RATE } from "../strategy/margin";
import {accountSnapshot,accountDecision,equityStopPrice,type AccountRules,type AccountSnapshot} from "../strategy/account-rules";
/**
 * Cross-market (cross-sectional) backtest engine.
 *
 * The single-instrument engine in `backtest.ts` runs a graph over one candle
 * series and holds at most one position. A cross-sectional strategy —
 * betting-against-beta, momentum, carry, anything that *ranks* instruments —
 * cannot be expressed that way: it needs every instrument's bar at the same
 * instant and it holds many positions at once, long and short, with sizes that
 * change on every rebalance.
 *
 * So this is a second engine rather than a change to the first one. What it
 * deliberately keeps identical is the part that decides whether results are
 * believable:
 *
 *   - Decide on a bar's close, fill at the NEXT bar's open. A rank computed
 *     from closing prices cannot be traded at those closing prices.
 *   - Slippage moves every fill against the trade; fees are charged on the
 *     absolute notional traded, both ways.
 *   - Funding is charged per open position per bar, long pays positive.
 *   - Metrics come from `computeMetrics`, the same function the
 *     single-instrument engine uses, so numbers mean the same thing in both.
 *
 * Accounting is futures-style, tracked as cash plus mark-to-market:
 *
 *     equity = cash + Σ qty_i · close_i          (qty_i signed)
 *
 * Gross notional reserves initial margin at the configured strategy leverage.
 * Fees and slippage consume equity independently of that multiplier.

 */

import { computeMetrics } from "./metrics";
import type { BacktestMetrics } from "./metrics";
import type { Candle, EquityPoint, TradeRecord } from "./backtest";
import type { Panel } from "./panel";
import { closeAt, equalWeightMarketReturns, indexFromReturns } from "./panel";
import type { FundingRate } from "../market-data/types";

// ─── Strategy interface ──────────────────────────────────────────────────────

/** What a cross-sectional strategy sees when it decides. */
export interface CrossMarketContext {
  /** Slot in `panel.timeline` whose close is being decided on. */
  index: number;
  /** ISO time of that slot. */
  time: string;
  panel: Panel;
  /** Signed base-unit holdings before this decision, by symbol. */
  positions: Readonly<Record<string, number>>;
  /** Equity marked at this bar's close. */
  equity: number;
  account?:AccountSnapshot;
  /** Symbols that have a bar at this slot, i.e. what is quoted right now. */
  tradable: string[];
}

/**
 * Target portfolio: weight per symbol as a signed fraction of equity.
 *
 * 0.1 means "hold a long worth 10% of equity"; -0.1 the short. The weights do
 * not have to sum to anything — a market-neutral book sums to ~0 and a levered
 * one has gross well above 1. Symbols left out are targeted at zero, so a
 * returned map is the whole intended book, not a delta.
 */
export interface TargetPortfolio {
  weights: Record<string, number>;
  /** Free-form per-rebalance detail, surfaced in the run log for research. */
  diagnostics?: Record<string, unknown>;
}

export interface CrossMarketStrategy {
  name: string;
  /**
   * Bars of history the strategy needs before its first decision. The engine
   * starts scoring after this many slots, so the equity curve does not open
   * with a long flat stretch that would distort Sharpe and drawdown.
   */
  warmupBars: number;
  /**
   * Decide the target book from this bar's close. Return null to hold the
   * current book unchanged — that is how a monthly strategy says "not a
   * rebalance date" without paying turnover.
   */
  decide(ctx: CrossMarketContext): TargetPortfolio | null;
  snapshot?(): unknown;
  restore?(state: unknown): void;
}

// ─── Config ──────────────────────────────────────────────────────────────────

export interface PortfolioFill {
  time: string;
  symbol: string;
  quantity: number;
  price: number;
  fee: number;
}
export interface CrossMarketConfig {
  accountRules?:AccountRules;
  onFill?: (fill: PortfolioFill) => void;
  /** Keep the book open and return a checkpoint for paper replay. */
  finalize?: boolean;
  initialState?: CrossMarketCheckpoint;
  /** Paper data gaps must not be mistaken for confirmed delistings. */
  retireMissing?: boolean;
  initialCapital: number;
  /** Taker fee in basis points, charged on absolute notional traded. */
  feeBps: number;
  /** One-way slippage in basis points; buys fill up, sells fill down. */
  slippageBps: number;
  /** Funding events per symbol. Omitted symbols are charged no funding. */
  fundingRates?: Record<string, FundingRate[]>;
  /**
   * First slot to score. Defaults to the strategy's `warmupBars`. The strategy
   * still sees panel history before this slot — it is warmup, not a truncated
   * dataset.
   */
  startIndex?: number;
  /** Stop scoring after this slot (inclusive). Defaults to the last slot. */
  endIndex?: number;
  /**
   * Instruments that must be quoted at a slot before the equal-weight
   * benchmark counts it. Guards the early panel, where an "index" of two coins
   * is not a market. Capped at the panel's own width, so a deliberately small
   * panel still gets a benchmark instead of a flat line.
   */
  marketMinAssets?: number;
}

export const DEFAULT_CROSS_MARKET_CONFIG: CrossMarketConfig = {
  initialCapital: 100_000,
  feeBps: 5,
  slippageBps: 10,
};

// ─── Result ──────────────────────────────────────────────────────────────────

export interface RebalanceRecord {
  time: string;
  index: number;
  equityBefore: number;
  /** Target weights the strategy asked for. */
  targetWeights: Record<string, number>;
  /** Weights actually achieved, after dropping symbols with no quote. */
  filledWeights: Record<string, number>;
  /** Absolute notional traded, as a fraction of equity. */
  turnover: number;
  feesPaid: number;
  /** Symbols the strategy wanted but could not be traded at this slot. */
  skipped: string[];
  diagnostics?: Record<string, unknown>;
}

export interface SymbolAttribution {
  symbol: string;
  /** Realised PnL net of this symbol's fees. */
  realizedPnl: number;
  feesPaid: number;
  fundingPaid: number;
  /** Absolute notional traded across the run. */
  tradedNotional: number;
  episodes: number;
  /** Bars held long / short, for reading what the strategy actually did. */
  barsLong: number;
  barsShort: number;
}

export interface CrossMarketResult {
  checkpoint: CrossMarketCheckpoint;
  openPositions: Array<{ symbol: string; qty: number; entryPrice: number; markPrice: number; unrealizedPnl: number }>;
  metrics: BacktestMetrics;
  equityCurve: EquityPoint[];
  /** One record per symbol position episode (zero → position → zero). */
  trades: TradeRecord[];
  rebalances: RebalanceRecord[];
  attribution: SymbolAttribution[];
  /** Equal-weight universe index over the scored window: the benchmark. */
  benchmark: Candle[];
  exposure: {
    /** Gross = Σ|notional| / equity, net = Σ notional / equity. */
    meanGrossLeverage: number;
    maxGrossLeverage: number;
    meanNetExposure: number;
    meanPositionCount: number;
  };
  costs: {
    feesPaid: number;
    fundingPaid: number;
    /** Mean per-rebalance turnover as a fraction of equity. */
    meanTurnover: number;
  };
  /** Anything the run needs the reader to know: holes, stops, dropped orders. */
  warnings: string[];
  scoredFrom: string;
  scoredTo: string;
  barCount: number;
}

// ─── Engine ──────────────────────────────────────────────────────────────────

interface Lot {
  /** Signed quantity held. */
  qty: number;
  /** Volume-weighted entry price of the current episode. */
  episodeRiskBudget?:number;
  realizedPricePnl?:number;
  avgEntry: number;
  entryTime: string;
  /** Realised PnL of the current episode so far, net of fees charged to it. */
  realized: number;
  /** Largest absolute quantity held during the episode (for the trade record). */
  peakQty: number;
  /** Notional-weighted exit price accumulator, for the closing record. */
  exitNotional: number;
  exitQty: number;
}

/** JSON-serializable accounting and strategy state, shared by backtest and paper. */
export interface CrossMarketCheckpoint {
  account?:AccountSnapshot;
  accountHalted?:boolean;
  liquidatedAt?:string;
  blockEntry?:boolean;
  nextIndex: number;
  scoreStartIndex: number;
  cash: number;
  positions: Record<string, number>;
  lots: Record<string, Lot>;
  lastMark: Record<string, number>;
  trades: TradeRecord[];
  equityCurve: EquityPoint[];
  rebalances: RebalanceRecord[];
  attribution: Record<string, SymbolAttribution>;
  pendingWeights: Record<string, number> | null;
  pendingDiagnostics?: Record<string, unknown>;
  totalFees: number;
  totalFunding: number;
  grossSum: number;
  grossMax: number;
  netSum: number;
  positionCountSum: number;
  warnings: string[];
  strategyState?: unknown;
}

export function runCrossMarketBacktest(
  strategy: CrossMarketStrategy,
  panel: Panel,
  config: CrossMarketConfig = DEFAULT_CROSS_MARKET_CONFIG,
): CrossMarketResult {
  const prior = config.initialState ? structuredClone(config.initialState) : undefined;
  if (prior) strategy.restore?.(prior.strategyState);
  const warnings: string[] = prior?.warnings ?? [];
  const n = panel.timeline.length;

  const startIndex = prior?.nextIndex ?? Math.max(0, config.startIndex ?? strategy.warmupBars);
  const scoreStartIndex = prior?.scoreStartIndex ?? startIndex;
  const endIndex = Math.min(n - 1, config.endIndex ?? n - 1);

  if (n === 0 || (!prior && startIndex > endIndex)) {
    throw new Error(
      `Cross-market backtest has no scorable bars: panel has ${n} slots, ` +
        `scoring window [${startIndex}, ${endIndex}]. ` +
        `The strategy needs ${strategy.warmupBars} warmup bars — widen the date range.`,
    );
  }

  const feeRate = config.feeBps / 10_000;
  const slipRate = config.slippageBps / 10_000;
  const fundingBySlot = bucketFunding(panel, config.fundingRates);

  // ── Book state ───────────────────────────────────────────────────────────
  let cash = prior?.cash ?? config.initialCapital;
  const positions: Record<string, number> = prior?.positions ?? {};
  const lots: Record<string, Lot> = prior?.lots ?? {};
  /** Last price each held symbol could be marked at, for stale marks. */
  const lastMark: Record<string, number> = prior?.lastMark ?? {};

  const trades: TradeRecord[] = prior?.trades ?? [];
  const equityCurve: EquityPoint[] = prior?.equityCurve ?? [];
  const rebalances: RebalanceRecord[] = prior?.rebalances ?? [];
  const attribution: Record<string, SymbolAttribution> = prior?.attribution ?? {};

  let pendingWeights: Record<string, number> | null = prior?.pendingWeights ?? null;
  let pendingDiagnostics: Record<string, unknown> | undefined = prior?.pendingDiagnostics;
  let totalFees = prior?.totalFees ?? 0;
  let totalFunding = prior?.totalFunding ?? 0;
  let grossSum = prior?.grossSum ?? 0;
  let grossMax = prior?.grossMax ?? 0;
  let netSum = prior?.netSum ?? 0;
  let positionCountSum = prior?.positionCountSum ?? 0;
  const leverage = config.accountRules?.leverageMode === "auto" ? 1 : config.accountRules?.leverage ?? 1;
  let liquidatedAt = prior?.liquidatedAt;
  let stopped = false;
  let account=prior?.account;
  let accountHalted=prior?.accountHalted??false;
  let blockEntry=prior?.blockEntry??false;
  let entryEquity=config.initialCapital;

  for (let i = startIndex; i <= endIndex; i++) {
    const time = panel.timeline[i];

    // ── 1. Fill the previous bar's decision at this bar's open ─────────────
    checkMargin(i, time, "open");
    if (pendingWeights && !liquidatedAt) {
      const equityAtOpen = markEquity(panel, cash, positions, lastMark, i, "open");
      entryEquity=equityAtOpen;
      const record = rebalance(
        pendingWeights,
        equityAtOpen,
        i,
        time,
        pendingDiagnostics,
      );
      rebalances.push(record);
      pendingWeights = null;
      pendingDiagnostics = undefined;
    }

    // Evaluate protective stops and cross-margin calls in price order along the
    // same adverse path. Recompute the margin buffer after each protective fill.
    const stops: {symbol:string; price:number; at:number}[] = [];
    if (config.accountRules?.entryRiskPct) {
      for (const symbol of Object.keys(lots).sort()) {
        const lot = lots[symbol], qty = positions[symbol], bar = panel.series[symbol]?.bars[i];
        if (!qty || lot.episodeRiskBudget == null || !bar) continue;
        const stop = equityStopPrice(lot.avgEntry, qty, lot.episodeRiskBudget, lot.realizedPricePnl);
        const end = qty > 0 ? bar.low : bar.high;
        if (qty > 0 ? end > stop : end < stop) continue;
        const price = qty > 0 ? Math.min(stop, bar.open) : Math.max(stop, bar.open);
        stops.push({symbol, price, at:price === bar.open ? 0 : (price - bar.open) / (end - bar.open)});
      }
    }
    let from = 0;
    for (const stop of stops.sort((a,b) => a.at - b.at)) {
      checkMargin(i, time, "adverse", from, stop.at);
      if (liquidatedAt) break;
      closeOut(stop.symbol, stop.price, time);
      trades[trades.length - 1].reasonClose = "Entry equity stop (" + stop.symbol + ")";
      from = stop.at;
    }
    checkMargin(i, time, "adverse", from, 1);

    // ── 2. Funding on open positions ──────────────────────────────────────
    for (const symbol of Object.keys(positions).sort()) {
      const qty = positions[symbol];
      if (qty === 0) continue;
      const rate = fundingBySlot[symbol]?.[i];
      if (!rate) continue;
      const mark = closeAt(panel, symbol, i) ?? lastMark[symbol];
      if (mark == null) continue;
      // Long pays when the rate is positive, short receives it.
      const payment = qty * mark * rate;
      cash -= payment;
      totalFunding += payment;
      stat(symbol).fundingPaid += payment;
    }

    // ── 3. Retire positions whose instrument stopped trading ──────────────
    for (const symbol of Object.keys(positions).sort()) {
      if (positions[symbol] === 0) continue;
      if (config.retireMissing === false) continue;
      const series = panel.series[symbol];
      const hasBar = series?.bars[i] != null;
      if (hasBar) continue;
      if (series && i <= series.lastBarIndex) continue; // temporary hole: keep the stale mark

      const exit = lastMark[symbol];
      if (exit == null) continue;
      closeOut(symbol, exit, time);
      warnings.push(
        `${symbol}: series ends at ${panel.timeline[series?.lastBarIndex ?? i]}; ` +
          `position closed at its last close (${exit}).`,
      );
    }

    // ── 4. Mark to market on this bar's close ─────────────────────────────
    for (const symbol of panel.symbols) {
      const c = closeAt(panel, symbol, i);
      if (c != null) lastMark[symbol] = c;
    }

    checkMargin(i, time, "close");
    const equity = markEquity(panel, cash, positions, lastMark, i, "close");
    equityCurve.push({ time, equity: round(equity) });

    // Exposure stats, read at the close like equity.
    let gross = 0;
    let net = 0;
    let count = 0;
    for (const symbol of Object.keys(positions).sort()) {
      const qty = positions[symbol];
      if (qty === 0) continue;
      const mark = closeAt(panel, symbol, i) ?? lastMark[symbol];
      if (mark == null) continue;
      gross += Math.abs(qty * mark);
      net += qty * mark;
      count++;
      if (qty > 0) stat(symbol).barsLong++;
      else stat(symbol).barsShort++;
    }
    if (equity > 0) {
      grossSum += gross / equity;
      netSum += net / equity;
      grossMax = Math.max(grossMax, gross / equity);
    }
    positionCountSum += count;

    let flatten=false;
    if(config.accountRules){
      const unrealized=Object.entries(lots).reduce((sum,[symbol,lot])=>sum+(positions[symbol]??0)*((lastMark[symbol]??lot.avgEntry)-lot.avgEntry),0);
      account=accountSnapshot(config.initialCapital,equity,unrealized,gross,account?.peakEquity,leverage);
      const decision=accountDecision(config.accountRules,account);
      if(decision==="halt" && !accountHalted){accountHalted=true;warnings.push("Account risk halt at "+time);}
      flatten=decision==="flatten" || accountHalted;
      blockEntry=decision==="blockEntry";
    }
    if (liquidatedAt && count === 0) { stopped = true; break; }
    if (equity <= 0 && !liquidatedAt) {
      warnings.push(
        `Equity reached ${round(equity)} at ${time}; the run stops there. ` +
          `A levered book can be wiped out — read this as a blown account, not a 100% loss.`,
      );
      stopped = true;
      break;
    }

    // ── 5. Decide the next book, to be filled at the next bar's open ──────
    if (i < endIndex || config.finalize === false) {
      const tradable = panel.symbols.filter((s) => panel.series[s].bars[i] != null);
      const decision = flatten ? (count ? {weights:{},diagnostics:{reason:accountHalted?"Account risk halt":"Account risk exit"}} : null) : strategy.decide({
        index: i,
        time,
        panel,
        positions: { ...positions },
        equity, account,
        tradable,
      });
      if (decision) {
        pendingWeights = decision.weights;
        pendingDiagnostics = decision.diagnostics;
      }
    }
  }

  // ── Close the book at the final scored bar ───────────────────────────────
  const finalIndex = stopped ? equityCurve.length + scoreStartIndex - 1 : endIndex;
  const finalTime = panel.timeline[finalIndex];
  for (const symbol of Object.keys(positions).sort()) {
    if (config.finalize === false && !stopped) break;
    if (positions[symbol] === 0) continue;
    const exit = closeAt(panel, symbol, finalIndex) ?? lastMark[symbol];
    if (exit == null) continue;
    closeOut(symbol, exit, finalTime);
  }
  if (equityCurve.length > 0) {
    // Marked rather than read off cash: a symbol with no price at all to close
    // against is still held, and dropping it from the final equity would book
    // a silent loss of its whole value.
    const finalEquity = markEquity(panel, cash, positions, lastMark, finalIndex, "close");
    equityCurve[equityCurve.length - 1] = {
      time: finalTime,
      equity: round(finalEquity),
    };
  }

  // ── Benchmark + metrics ──────────────────────────────────────────────────
  const minAssets = Math.max(
    1,
    Math.min(config.marketMinAssets ?? 5, panel.symbols.length),
  );
  const marketReturns = equalWeightMarketReturns(panel, minAssets);
  const fullIndex = indexFromReturns(panel, marketReturns, 100);
  const benchmark = fullIndex.slice(scoreStartIndex, finalIndex + 1);

  const barCount = equityCurve.length;
  const metrics = computeMetrics(
    trades,
    config.initialCapital,
    equityCurve,
    benchmark,
    totalFunding,
    panel.timeframeMs,
  );

  return {
    checkpoint: {
      account,accountHalted,blockEntry,liquidatedAt,
      nextIndex: finalIndex + 1, scoreStartIndex, cash, positions, lots, lastMark,
      trades, equityCurve, rebalances, attribution, pendingWeights, pendingDiagnostics,
      totalFees, totalFunding, grossSum, grossMax, netSum, positionCountSum, warnings,
      strategyState: strategy.snapshot?.(),
    },
    openPositions: Object.entries(positions).filter(([, qty]) => qty !== 0).map(([symbol, qty]) => ({
      symbol, qty, entryPrice: lots[symbol].avgEntry, markPrice: lastMark[symbol],
      unrealizedPnl: qty * (lastMark[symbol] - lots[symbol].avgEntry),
    })),
    metrics,
    equityCurve,
    trades,
    rebalances,
    attribution: Object.values(attribution).sort((a, b) => b.realizedPnl - a.realizedPnl),
    benchmark,
    exposure: {
      meanGrossLeverage: round(barCount > 0 ? grossSum / barCount : 0),
      maxGrossLeverage: round(grossMax),
      meanNetExposure: round(barCount > 0 ? netSum / barCount : 0),
      meanPositionCount: round(barCount > 0 ? positionCountSum / barCount : 0),
    },
    costs: {
      feesPaid: round(totalFees),
      fundingPaid: round(totalFunding),
      meanTurnover: round(
        rebalances.length > 0
          ? rebalances.reduce((s, r) => s + r.turnover, 0) / rebalances.length
          : 0,
      ),
    },
    warnings,
    scoredFrom: panel.timeline[scoreStartIndex],
    scoredTo: finalTime,
    barCount,
  };

  // ── Internals that need the closures above ─────────────────────────────────

  function stat(symbol: string): SymbolAttribution {
    if (!attribution[symbol]) {
      attribution[symbol] = {
        symbol,
        realizedPnl: 0,
        feesPaid: 0,
        fundingPaid: 0,
        tradedNotional: 0,
        episodes: 0,
        barsLong: 0,
        barsShort: 0,
      };
    }
    return attribution[symbol];
  }

  /**
   * Move the book to `targetWeights`, filling at slot `i`'s open.
   *
   * Target quantities are sized off equity marked at the same open the trades
   * fill at, so the weights the run achieves are the weights it reports.
   */
  function rebalance(
    targetWeights: Record<string, number>,
    equityAtOpen: number,
    i: number,
    time: string,
    diagnostics: Record<string, unknown> | undefined,
  ): RebalanceRecord {
    const skipped: string[] = [];
    const filledWeights: Record<string, number> = {};
    let turnoverNotional = 0;
    let feesThisRebalance = 0;

    // Every symbol currently held or newly targeted has to be considered:
    // a symbol absent from the target is a symbol to close.
    const touched = new Set<string>([
      ...Object.keys(positions).filter((s) => positions[s] !== 0),
      ...Object.keys(targetWeights),
    ]);

    // Unquoted holdings still consume collateral. Scale the tradable targets together
    // so long and short legs cannot finance each other through their signed weights.
    let frozenGross = 0;
    const orders: { symbol: string; openPrice: number; currentQty: number; targetQty: number }[] = [];
    // Postgres JSONB can reorder checkpoint keys between paper polls.
    for (const symbol of [...touched].sort()) {
      const openPrice = panel.series[symbol]?.bars[i]?.open ?? null;
      const targetWeight = targetWeights[symbol] ?? 0;

      if (openPrice == null || openPrice <= 0) {
        // Not quoted at the fill: the order cannot be placed. Any existing
        // position simply stays on — pretending otherwise would be a fill at
        // a price that did not exist.
        if (targetWeight !== 0) skipped.push(symbol);
        const held = positions[symbol] ?? 0;
        if (held !== 0 && lastMark[symbol] != null && equityAtOpen > 0) {
          frozenGross += Math.abs(held * lastMark[symbol]);
          filledWeights[symbol] = round6((held * lastMark[symbol]) / equityAtOpen);
        }
        continue;
      }

      const currentQty = positions[symbol] ?? 0;
      let targetQty =
        equityAtOpen > 0 ? (targetWeight * equityAtOpen) / openPrice : 0;
      if(blockEntry)targetQty=Math.sign(currentQty)===Math.sign(targetQty)?Math.sign(currentQty)*Math.min(Math.abs(currentQty),Math.abs(targetQty)):0;
      orders.push({ symbol, openPrice, currentQty, targetQty });
    }

    function requiredCapital(scale: number) {
      let total = frozenGross / leverage;
      for (const { openPrice, currentQty, targetQty } of orders) {
        const qty = targetQty * scale;
        const delta = qty - currentQty;
        const fill = openPrice * (1 + Math.sign(delta) * slipRate);
        total += Math.abs(qty * openPrice) / leverage + Math.abs(delta) * (openPrice * slipRate + fill * feeRate);
      }
      return total;
    }

    let scale = 1;
    if (requiredCapital(1) > equityAtOpen) {
      // Turnover costs depend on the target, including when an existing position flips.
      let low = 0;
      let high = 1;
      for (let iteration = 0; iteration < 48; iteration++) {
        const mid = (low + high) / 2;
        if (requiredCapital(mid) <= equityAtOpen) low = mid;
        else high = mid;
      }
      scale = low;
    }
    const exposureChange = (order: typeof orders[number]) =>
      (Math.abs(order.targetQty * scale) - Math.abs(order.currentQty)) * order.openPrice;
    orders.sort((a, b) => exposureChange(a) - exposureChange(b));
    for (const { symbol, openPrice, currentQty, targetQty } of orders) {
      const deltaQty = targetQty * scale - currentQty;

      if (Math.abs(deltaQty * openPrice) > 1e-9) {
        const fillPrice = openPrice * (1 + (deltaQty > 0 ? slipRate : -slipRate));
        const tradeNotional = Math.abs(deltaQty * fillPrice);
        const fee = tradeNotional * feeRate;

        applyFill(symbol, deltaQty, fillPrice, fee, time);

        turnoverNotional += tradeNotional;
        feesThisRebalance += fee;
      }

      if (equityAtOpen > 0 && (positions[symbol] ?? 0) !== 0) {
        filledWeights[symbol] = round6(
          ((positions[symbol] ?? 0) * openPrice) / equityAtOpen,
        );
      }
    }

    return {
      time,
      index: i,
      equityBefore: round(equityAtOpen),
      targetWeights: roundWeights(targetWeights),
      filledWeights,
      turnover: round6(equityAtOpen > 0 ? turnoverNotional / equityAtOpen : 0),
      feesPaid: round(feesThisRebalance),
      skipped,
      ...(diagnostics ? { diagnostics } : {}),
    };
  }

  /**
   * Apply one fill: update cash, the signed position, episode bookkeeping and
   * the per-symbol attribution.
   *
   * A fill that crosses zero is split into a close of the old side and an open
   * of the new one, so a long-to-short flip produces two trade records rather
   * than one incoherent record with a negative quantity.
   */
  function applyFill(
    symbol: string,
    deltaQty: number,
    fillPrice: number,
    fee: number,
    time: string,
  ): void {
    const current = positions[symbol] ?? 0;

    if (current !== 0 && Math.sign(current + deltaQty) === -Math.sign(current)) {
      // Crossing zero: close the existing side first, at this same price.
      const closingQty = -current;
      applyFill(symbol, closingQty, fillPrice, fee * Math.abs(closingQty / deltaQty), time);
      const remaining = deltaQty - closingQty;
      if (Math.abs(remaining) > 1e-12) {
        applyFill(
          symbol,
          remaining,
          fillPrice,
          fee * Math.abs(remaining / deltaQty),
          time,
        );
      }
      return;
    }

    config.onFill?.({ time, symbol, quantity: deltaQty, price: fillPrice, fee });
    cash -= deltaQty * fillPrice;
    cash -= fee;
    totalFees += fee;

    const s = stat(symbol);
    s.feesPaid += fee;
    s.tradedNotional += Math.abs(deltaQty * fillPrice);

    const next = current + deltaQty;
    positions[symbol] = Math.abs(next) < 1e-12 ? 0 : next;

    const lot = lots[symbol];

    if (current === 0 || !lot) {
      // Opening a new episode.
      lots[symbol] = {
        ...(config.accountRules?.entryRiskPct && {episodeRiskBudget:entryEquity*config.accountRules.entryRiskPct/100}),
        qty: positions[symbol],
        avgEntry: fillPrice,
        entryTime: time,
        realized: -fee,
        peakQty: Math.abs(positions[symbol]),
        exitNotional: 0,
        exitQty: 0,
      };
      s.episodes++;
      return;
    }

    const increasing = Math.sign(deltaQty) === Math.sign(current);

    if (increasing) {
      // Weighted-average entry across adds.
      const totalQty = Math.abs(current) + Math.abs(deltaQty);
      lot.avgEntry =
        (lot.avgEntry * Math.abs(current) + fillPrice * Math.abs(deltaQty)) / totalQty;
      lot.qty = positions[symbol];
      lot.peakQty = Math.max(lot.peakQty, Math.abs(positions[symbol]));
      lot.realized -= fee;
      return;
    }

    // Reducing: realise PnL on the closed quantity.
    const closedQty = Math.min(Math.abs(deltaQty), Math.abs(current));
    const direction = current > 0 ? 1 : -1;
    const pnl = direction * closedQty * (fillPrice - lot.avgEntry);

    lot.realizedPricePnl=(lot.realizedPricePnl??0)+pnl;
    lot.realized += pnl - fee;
    lot.exitNotional += fillPrice * closedQty;
    lot.exitQty += closedQty;
    lot.qty = positions[symbol];
    s.realizedPnl += pnl - fee;

    if (positions[symbol] === 0) {
      trades.push({
        side: direction > 0 ? "long" : "short",
        entryTime: lot.entryTime,
        entryPrice: round(lot.avgEntry),
        exitTime: time,
        exitPrice: round(lot.exitQty > 0 ? lot.exitNotional / lot.exitQty : fillPrice),
        qty: round6(lot.peakQty),
        pnl: round(lot.realized),
        reasonOpen: `${strategy.name}(${symbol})`,
        reasonClose: `${strategy.name}(${symbol})`,
      });
      delete lots[symbol];
    }
  }

  // Model adverse intrabar moves along a straight path from each quoted open
  // to the long low / short high. Missing quotes are marked but never filled.
  function checkMargin(i: number, time: string, phase: "open" | "adverse" | "close", from = 0, to = 1) {
    const held = Object.entries(positions).filter(([, qty]) => qty !== 0);
    if (!held.length) return;
    let startBuffer = cash, endBuffer = cash;
    const quotes: {symbol:string; start:number; end:number}[] = [];
    for (const [symbol, qty] of held) {
      const bar = panel.series[symbol]?.bars[i];
      const open = bar?.open ?? lastMark[symbol];
      const extreme = !bar || phase === "open" ? open : phase === "close" ? bar.close : qty > 0 ? bar.low : bar.high;
      const start = open + (extreme - open) * from, end = open + (extreme - open) * to;
      const factor = qty - Math.abs(qty) * MAINTENANCE_RATE;
      startBuffer += factor * start;
      endBuffer += factor * end;
      if (bar) quotes.push({symbol,start,end});
    }
    if (!liquidatedAt && endBuffer > 0) return;
    let t = 1;
    if (phase === "adverse" && !liquidatedAt) {
      t = startBuffer <= 0 ? 0 : startBuffer / (startBuffer - endBuffer);
    }
    if (!liquidatedAt) warnings.push("Margin liquidation at " + time);
    liquidatedAt ??= time;
    accountHalted = true;
    pendingWeights = null;
    for (const {symbol,start,end} of quotes) {
      closeOut(symbol, start + t * (end - start), time);
      trades[trades.length - 1].reasonClose = "Margin liquidation (" + symbol + ")";
    }
  }

  /** Flatten one symbol at `exitPrice`, charging fee and slippage. */
  function closeOut(symbol: string, exitPrice: number, time: string): void {
    const qty = positions[symbol] ?? 0;
    if (qty === 0) return;
    const deltaQty = -qty;
    const fillPrice = exitPrice * (1 + (deltaQty > 0 ? slipRate : -slipRate));
    const fee = Math.abs(deltaQty * fillPrice) * feeRate;
    applyFill(symbol, deltaQty, fillPrice, fee, time);
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Mark the book at slot `i`: cash plus the signed value of every holding.
 *
 * A symbol with no bar at `i` is marked at its last known close. That is a
 * stale mark, and it is the honest one: the alternative is to drop the holding
 * from equity, which would make a trading halt look like a free liquidation.
 */
function markEquity(
  panel: Panel,
  cash: number,
  positions: Record<string, number>,
  lastMark: Record<string, number>,
  i: number,
  which: "open" | "close",
): number {
  let marked = cash;
  for (const symbol of Object.keys(positions).sort()) {
    const qty = positions[symbol];
    if (qty === 0) continue;
    const bar = panel.series[symbol]?.bars[i];
    const price = bar ? (which === "open" ? bar.open : bar.close) : lastMark[symbol];
    if (price == null) continue;
    marked += qty * price;
  }
  return marked;
}

/**
 * Pre-bucket funding events onto the panel timeline: `out[symbol][slot]` is the
 * summed funding rate applied during that bar.
 *
 * Scanning the event list per bar per symbol would be O(bars × symbols ×
 * events) — minutes of CPU for a 500-symbol panel. This is one pass per event.
 */
function bucketFunding(
  panel: Panel,
  fundingRates: Record<string, FundingRate[]> | undefined,
): Record<string, Record<number, number>> {
  const out: Record<string, Record<number, number>> = {};
  if (!fundingRates) return out;

  const t0 = panel.timeline.length > 0 ? new Date(panel.timeline[0]).getTime() : 0;
  const tfMs = panel.timeframeMs;

  for (const [symbol, events] of Object.entries(fundingRates)) {
    const bySlot: Record<number, number> = {};
    for (const ev of events) {
      const slot = Math.floor((ev.fundingTime.getTime() - t0) / tfMs);
      if (slot < 0 || slot >= panel.timeline.length) continue;
      bySlot[slot] = (bySlot[slot] ?? 0) + ev.fundingRate;
    }
    out[symbol] = bySlot;
  }

  return out;
}

function roundWeights(w: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(w)) out[k] = round6(v);
  return out;
}

function round(n: number): number {
  return Math.round(n * 10_000) / 10_000;
}

function round6(n: number): number {
  return Math.round(n * 1_000_000) / 1_000_000;
}
