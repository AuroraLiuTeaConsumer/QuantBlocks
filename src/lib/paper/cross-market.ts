import {accountRulesSchema} from "../strategy/account-rules";
import { createPortfolioStrategy, resolvePortfolio } from "../strategy/cross-market/create";
import { portfolioWarmup } from "../strategy/cross-market/warmup";
import { z } from "zod";
import { prisma } from "../prisma";
import { loadPanel } from "../backtest/panel";
import { runCrossMarketBacktest, type CrossMarketResult } from "../backtest/cross-market";
import { parseCrossMarketConfig } from "../strategy/cross-market/config";
import { loadStoredUniverse } from "../market-data/universe";
import { TIMEFRAME_MS, type FundingRate } from "../market-data/types";
import { getTimescaleRepo } from "../market-data/storage/timescale.repo";
import { isCrossMarketPaperState, type CrossMarketPaperState } from "./cross-market-state";

const optionsSchema = z.object({
  replayFrom: z.string().datetime().optional(),
  initialCapital: z.number().positive().max(1e12).default(100_000),
  feeBps: z.number().min(0).max(1000).default(5),
  slippageBps: z.number().min(0).max(1000).default(10),
  includeFunding: z.boolean().default(true),
});
const json = (value: unknown) => JSON.parse(JSON.stringify(value));

function stateWithResult(
  state: Omit<CrossMarketPaperState, "checkpoint" | "metrics" | "openPositions" | "costs">,
  result: CrossMarketResult,
): CrossMarketPaperState {
  const {cash, positions, lots, lastMark, pendingWeights, strategyState, totalFees, totalFunding} = result.checkpoint;
  return {
    ...state,
    resumeBook: JSON.stringify({cash, positions, lots, lastMark, pendingWeights, strategyState, totalFees, totalFunding,account:result.checkpoint.account}),
    checkpoint: result.checkpoint,
    metrics: result.metrics,
    openPositions: result.openPositions,
    costs: result.costs,
  };
}

function sessionData(state: CrossMarketPaperState) {
  const curve = state.checkpoint.equityCurve;
  const equity = curve.at(-1)?.equity ?? state.initialEquity;
  const unrealizedPnl = state.openPositions.reduce((sum, p) => sum + p.unrealizedPnl, 0);
  return {
    engineState: json(state),
    equity,
    unrealizedPnl,
    realizedPnl: equity - state.initialEquity - unrealizedPnl,
    barCursor: curve.length ? new Date(curve[curve.length - 1].time) : null,
  };
}

async function funding(
  state: Pick<CrossMarketPaperState, "config" | "includeFunding">,
  from: Date,
  to: Date,
) {
  const rates: Record<string, FundingRate[]> = {};
  if (state.includeFunding) {
    // Fail visibly on storage errors; never silently drop carry from a running book.
    const rows = await getTimescaleRepo().queryFundingRatesMulti({
      exchange: state.config.universe.exchange,
      symbols: state.config.universe.symbols!,
      startTime: from,
      endTime: to,
    });
    for (const row of rows) (rates[row.symbol] ??= []).push(row);
  }
  return rates;
}

export async function startCrossMarketPaper(strategyId: string, raw: unknown) {
  const options = optionsSchema.parse(raw);
  const strategy = await prisma.strategy.findFirst({ where: { id: strategyId, deletedAt: null } });
  if (!strategy || strategy.language !== "cross_market")
    throw new Error("Multi-market strategy not found.");
  const existing = await prisma.paperSession.findFirst({
    where: { strategyId, status: "running" },
  });
  if (existing) return existing;
  const storedConfig = parseCrossMarketConfig(strategy);
  const config = {...storedConfig, ...await resolvePortfolio(storedConfig.kind, storedConfig.params)};
  const tfMs = TIMEFRAME_MS[config.universe.timeframe];
  const replayFrom = new Date(options.replayFrom ?? Date.now() - 90 * 86_400_000);
  const firstMs = Math.ceil(replayFrom.getTime() / tfMs) * tfMs;
  const closedBoundary = Math.floor(Date.now() / tfMs) * tfMs;
  if (firstMs >= closedBoundary)
    throw new Error("Replay start must be before the latest closed bar.");
  const warmup = portfolioWarmup(config.kind, config.params, config.universe.minBars);
  const historyFrom = new Date(firstMs - warmup * tfMs);
  const endTime = new Date(firstMs + tfMs);
  const stored = await loadStoredUniverse({ ...config.universe });
  const symbols = stored.slice(0, config.universe.maxSymbols ?? stored.length).map((s) => s.symbol);
  const loaded = await loadPanel({ ...config.universe, symbols, startTime: historyFrom, endTime });
  const minimum = Number(
    config.params.minUniverseSize ?? (config.kind === "equal-weight" ? 2 : 20),
  );
  if (loaded.panel.symbols.length < minimum)
    throw new Error(
      `Only ${loaded.panel.symbols.length} markets have enough warmup history. This strategy requires ${minimum}. Choose more markets, a later replay date, or adjust the strategy settings.`,
    );
  if (!loaded.panel.symbols.some((s) => loaded.panel.series[s].bars[warmup]))
    throw new Error(
      "No stored candles at the replay start. Choose a date within your data coverage.",
    );
  // Freeze the universe and configuration for the lifetime of this session.
  config.universe = { ...config.universe, symbols: loaded.panel.symbols };
  const base = {
    kind: "cross-market-paper-v1" as const,
    accountRules:accountRulesSchema.parse(strategy.accountRules??{}),
    initialEquity: options.initialCapital,
    config,
    historyFrom: historyFrom.toISOString(),
    feeBps: options.feeBps,
    slippageBps: options.slippageBps,
    includeFunding: options.includeFunding,
  };
  const result = runCrossMarketBacktest(
    await createPortfolioStrategy(config.kind, loaded.panel, config.params),
    loaded.panel,
    {
      accountRules:base.accountRules,
      initialCapital: options.initialCapital,
      feeBps: options.feeBps,
      slippageBps: options.slippageBps,
      fundingRates: await funding(base, historyFrom, endTime),
      startIndex: warmup,
      finalize: false,
      retireMissing: false,
    },
  );
  const state = stateWithResult(base, result);
  return prisma.$transaction(async (tx) => {
    // Serialize double-starts; check deletion/config changes after the expensive reads.
    await tx.$queryRaw`SELECT "id" FROM "Strategy" WHERE "id" = ${strategyId} FOR UPDATE`;
    const current = await tx.strategy.findUnique({ where: { id: strategyId } });
    if (
      !current ||
      current.deletedAt ||
      current.updatedAt.getTime() !== strategy.updatedAt.getTime()
    )
      throw new Error("Strategy changed while starting. Please try again.");
    const running = await tx.paperSession.findFirst({ where: { strategyId, status: "running" } });
    if (running) return running;
    return tx.paperSession.create({
      data: {
        strategyId,
        status: "running",
        instrument: "MULTI-MARKET",
        timeframe: config.universe.timeframe,
        mode: "cross-market-poll",
        useRealBars: true,
        startedAt: new Date(),
        ...sessionData(state),
      },
    });
  });
}

/** Each request advances at most five CLOSED slots. CAS makes overlapping polls,
 * stop and reset safe; a stale computation can never overwrite a newer session. */
export async function advanceCrossMarketPaper(sessionId: string, stop = false) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = await prisma.paperSession.findUnique({ where: { id: sessionId } });
    if (!row || row.status !== "running" || !isCrossMarketPaperState(row.engineState)) return row;
    const state = row.engineState;
    const tfMs = TIMEFRAME_MS[state.config.universe.timeframe];
    const origin = new Date(state.historyFrom).getTime();
    const next = state.checkpoint.nextIndex;
    const closedSlots = Math.floor((Math.floor(Date.now() / tfMs) * tfMs - origin) / tfMs);
    const endSlot = stop ? next : Math.min(next + 5, closedSlots);
    if (!stop && endSlot <= next) return row;
    const endTime = new Date(origin + endSlot * tfMs);
    const { panel } = await loadPanel({
      ...state.config.universe,
      symbols: state.config.universe.symbols!,
      startTime: new Date(origin),
      endTime,
      minBars: 0,
      minCoverage: 0,
    });
    // Do not walk into missing ingestion or invent stale-price bars. Keep the
    // session running so it can catch up once the next slot is ingested.
    let last = next - 1;
    if (!stop) {
      for (let i = next; i < endSlot; i++) {
        if (!panel.symbols.some((s) => panel.series[s].bars[i])) break;
        last = i;
      }
      if (last < next) return row;
    }
    const result = runCrossMarketBacktest((stop ? {name: state.config.kind, warmupBars: 0, decide: () => null} : await createPortfolioStrategy(state.config.kind, panel, state.config.params)), panel, {
      accountRules:state.accountRules,
      initialCapital: state.initialEquity,
      feeBps: state.feeBps,
      slippageBps: state.slippageBps,
      fundingRates: await funding(state, new Date(origin), endTime),
      initialState: {...state.checkpoint, ...(state.resumeBook ? JSON.parse(state.resumeBook) : {})},
      endIndex: last,
      finalize: stop,
      retireMissing: false,
    });
    const updated = stateWithResult(state, result);
    const saved = await prisma.paperSession.updateMany({
      where: {
        id: sessionId,
        status: "running",
        updatedAt: row.updatedAt,
        barCursor: row.barCursor,
      },
      data: {
        ...sessionData(updated),
        ...(stop || (updated.checkpoint.liquidatedAt ? !result.openPositions.length : result.metrics.totalReturnPct <= -100) ? { status: "stopped" } : {}),
      },
    });
    if (saved.count) return prisma.paperSession.findUnique({ where: { id: sessionId } });
  }
  return prisma.paperSession.findUnique({ where: { id: sessionId } });
}
