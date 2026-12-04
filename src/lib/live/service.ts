import { MAX_LEVERAGE } from "../strategy/margin";
import { accountRulesSchema } from "../strategy/account-rules";
/**
 * Live trading operations used by the API routes: accounts, arming a
 * strategy, and operator requests. Only the live worker sends orders; routes
 * write intent and the worker acts on it, so the exchange has one writer.
 */

import { z } from "zod";
import { Prisma, type LiveAccount } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { resolveInstrument, isTimeframe, type Timeframe } from "@/lib/market-data/types";
import { assertTradableInstrument } from "@/lib/market-data/binance-futures";
import { getBacktestDataLoader, InsufficientDataError } from "@/lib/backtest/data-loader";
import { HistoricalDataIngestionService } from "@/lib/market-data/ingestion/historical-service";
import { assertNetworkAllowed } from "./config";
import { decryptCredentials, encryptCredentials } from "./secrets";
import { CcxtVenue, venueSymbolFor } from "./venues/ccxt-venue";
import { shadowSessionData, warmupStart } from "./shadow";
import type { ExecutionVenue, Network, VenueCredentials } from "./types";

export class LiveError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function openVenue(account: Pick<LiveAccount, "credentials" | "network">): ExecutionVenue {
  return new CcxtVenue(decryptCredentials(account.credentials), account.network as Network);
}

// ── Accounts ─────────────────────────────────────────────────────────────────

const hex = (len: number) => new RegExp(`^0x[0-9a-fA-F]{${len}}$`);
export const accountInput = z.discriminatedUnion("venue", [
  z.object({
    venue: z.literal("hyperliquid"),
    network: z.enum(["testnet", "mainnet"]),
    label: z.string().trim().min(1).max(60),
    accountAddress: z.string().trim().regex(hex(40), "Account address must be 0x followed by 40 hex characters."),
    agentPrivateKey: z.string().trim().regex(hex(64), "API wallet private key must be 0x followed by 64 hex characters."),
  }).strict(),
  z.object({
    venue: z.literal("binance"),
    network: z.enum(["testnet", "mainnet"]),
    label: z.string().trim().min(1).max(60),
    apiKey: z.string().trim().min(16).max(128),
    apiSecret: z.string().trim().min(16).max(128),
  }).strict(),
]);

/** What the API may show about an account. Never includes credentials. */
export function publicAccount(a: LiveAccount) {
  return { id: a.id, label: a.label, venue: a.venue, network: a.network, publicId: a.publicId, createdAt: a.createdAt };
}

export async function createAccount(raw: unknown) {
  const input = accountInput.parse(raw);
  assertNetworkAllowed(input.network);
  const creds: VenueCredentials =
    input.venue === "hyperliquid"
      ? { venue: "hyperliquid", accountAddress: input.accountAddress.toLowerCase(), agentPrivateKey: input.agentPrivateKey }
      : { venue: "binance", apiKey: input.apiKey, apiSecret: input.apiSecret };
  const publicId = input.venue === "hyperliquid" ? input.accountAddress.toLowerCase() : `${input.apiKey.slice(0, 6)}…`;
  const account = await prisma.liveAccount.create({
    data: { label: input.label, venue: input.venue, network: input.network, publicId, credentials: encryptCredentials(creds) as unknown as Prisma.InputJsonValue },
  });
  return publicAccount(account);
}

/** Read-only connectivity check: balance and (for Binance) position mode. */
export async function checkAccount(id: string) {
  const account = await prisma.liveAccount.findUnique({ where: { id } });
  if (!account) throw new LiveError("Account not found", 404);
  const venue = openVenue(account);
  try {
    const symbol = account.venue === "hyperliquid" ? "BTC/USDC:USDC" : "BTC/USDT:USDT";
    await venue.preflight(symbol);
    const bal = await venue.getAccount();
    return { ok: true, equity: bal.equity, currency: bal.currency };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    await venue.close().catch(() => undefined);
  }
}

export async function deleteAccount(id: string) {
  const active = await prisma.liveSession.count({ where: { accountId: id } });
  if (active > 0) throw new LiveError("This account has live session history. Keep it for the audit trail.", 409);
  await prisma.liveAccount.delete({ where: { id } });
}

// ── Sessions ─────────────────────────────────────────────────────────────────

export const armInput = z
  .object({
    accountId: z.string().min(1),
    qtyMultiplier: z.number().positive().max(1_000).default(1),
    allocationUsd: z.number().positive(),
    maxNotionalUsd: z.number().positive(),
    maxLeverage: z.number().positive().max(MAX_LEVERAGE).refine(v => v <= 1 || Number.isInteger(v)),
    maxDailyLossPct: z.number().positive().max(100),
    hardStopPct: z.number().positive().max(50).nullable().default(null),
    maxSlippageBps: z.number().int().min(1).max(500).default(50),
    maxOrdersPerMinute: z.number().int().min(1).max(60).default(6),
    /** Mainnet only: must equal "LIVE <instrument>". */
    confirm: z.string().optional(),
  })
  .strict();

export function mainnetConfirmation(instrument: string): string {
  return `LIVE ${instrument}`;
}

async function ensureWarmupData(exchange: string, symbol: string, timeframe: Timeframe, now: Date) {
  const query = { exchange: exchange as never, symbol, timeframe, startTime: warmupStart(timeframe, now), endTime: now };
  const loader = getBacktestDataLoader();
  try {
    await loader.load(query);
  } catch (err) {
    if (!(err instanceof InsufficientDataError)) throw err;
    await new HistoricalDataIngestionService().ingest(query, (m) => console.log(`[live arm ingest] ${m}`));
    await loader.load(query);
  }
}

export async function armSession(strategyId: string, raw: unknown) {
  const input = armInput.parse(raw);
  const strategy = await prisma.strategy.findFirst({ where: { id: strategyId, deletedAt: null } });
  if (!strategy) throw new LiveError("Strategy not found", 404);
  if (strategy.language === "cross_market") throw new LiveError("Live trading supports single-market strategies only for now.");
  if (strategy.language === "python" && !strategy.pythonCode?.trim()) throw new LiveError("This strategy has no Python code.");
  if (!isTimeframe(strategy.timeframe)) throw new LiveError(`Unknown timeframe ${strategy.timeframe}.`);

  const account = await prisma.liveAccount.findUnique({ where: { id: input.accountId } });
  if (!account) throw new LiveError("Account not found", 404);
  assertNetworkAllowed(account.network as Network);
  if (account.network === "mainnet" && input.confirm !== mainnetConfirmation(strategy.instrument)) {
    throw new LiveError(`Mainnet needs confirmation: type "${mainnetConfirmation(strategy.instrument)}".`);
  }
  const riskRules = accountRulesSchema.parse(strategy.accountRules ?? {});
  if (riskRules.leverageMode === "auto")
    throw new LiveError("Per-order leverage is supported in backtests and paper trading only.");
  if (input.maxLeverage > (riskRules.leverage ?? 1))
    throw new LiveError("Set the leverage on the strategy before enabling it for live trading.");
  if (input.maxNotionalUsd > input.allocationUsd * input.maxLeverage) {
    throw new LiveError("Max notional cannot exceed allocation × max leverage.");
  }

  const mapping = resolveInstrument(strategy.instrument);
  const vs = venueSymbolFor(strategy.instrument, mapping?.exchange, account.venue as "hyperliquid" | "binance");
  if (!vs.ok) throw new LiveError(vs.error);
  if (!mapping) throw new LiveError(`Unknown instrument ${strategy.instrument}.`);
  try {
    await assertTradableInstrument(strategy.instrument);
  } catch (e) {
    throw new LiveError(e instanceof Error ? e.message : String(e), 422);
  }

  const now = new Date();
  try {
    await ensureWarmupData(mapping.exchange, mapping.symbol, strategy.timeframe, now);
  } catch (err) {
    throw new LiveError(`Not enough market data to warm up the strategy: ${err instanceof Error ? err.message : String(err)}`, 422);
  }

  // Exchange checks before anything is written.
  const venue = openVenue(account);
  try {
    await venue.preflight(vs.symbol);
    const spec = await venue.getMarket(vs.symbol);
    if (spec.maxLeverage != null && input.maxLeverage > spec.maxLeverage) {
      throw new LiveError(`${vs.symbol} allows at most ${spec.maxLeverage}x leverage.`);
    }
    const pos = await venue.getPosition(vs.symbol);
    if (pos.qty !== 0) {
      throw new LiveError(`The account already holds ${pos.qty} ${vs.symbol}. Close it on the exchange first; a live session starts flat.`, 409);
    }
    await venue.setLeverage(vs.symbol, input.maxLeverage);
  } catch (err) {
    if (err instanceof LiveError) throw err;
    throw new LiveError(`Exchange check failed: ${err instanceof Error ? err.message : String(err)}`, 502);
  } finally {
    await venue.close().catch(() => undefined);
  }

  try {
    return await prisma.$transaction(async (tx) => {
      const shadow = await tx.paperSession.create({ data: shadowSessionData(strategy, input.allocationUsd, now) });
      const session = await tx.liveSession.create({
        data: {
          strategyId,
          accountId: account.id,
          shadowSessionId: shadow.id,
          instrument: strategy.instrument,
          timeframe: strategy.timeframe,
          venueSymbol: vs.symbol,
          status: "warming",
          qtyMultiplier: input.qtyMultiplier,
          allocationUsd: input.allocationUsd,
          maxNotionalUsd: input.maxNotionalUsd,
          maxLeverage: input.maxLeverage,
          maxDailyLossPct: input.maxDailyLossPct,
          hardStopPct: input.hardStopPct,
          maxSlippageBps: input.maxSlippageBps,
          maxOrdersPerMinute: input.maxOrdersPerMinute,
          armedAt: now,
        },
      });
      await tx.liveEvent.create({
        data: {
          sessionId: session.id,
          level: "info",
          kind: "armed",
          message: `Armed on ${account.label} (${account.venue} ${account.network}) for ${vs.symbol}. Warming up the strategy; only entries after now are traded.`,
        },
      });
      return session;
    });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new LiveError(`Another live session is already active for ${vs.symbol} on this account.`, 409);
    }
    throw err;
  }
}

export const actionInput = z.object({ action: z.enum(["pause", "resume", "stop", "kill"]) }).strict();

export async function requestAction(sessionId: string, raw: unknown) {
  const { action } = actionInput.parse(raw);
  const s = await prisma.liveSession.findUnique({ where: { id: sessionId } });
  if (!s) throw new LiveError("Live session not found", 404);
  if (s.status === "stopped") throw new LiveError("Session is already stopped.", 409);
  // Kill always wins; other requests do not overwrite a pending kill.
  if (s.requestedAction === "kill" && action !== "kill") throw new LiveError("A kill request is already pending.", 409);
  await prisma.liveSession.update({ where: { id: sessionId }, data: { requestedAction: action } });
  await prisma.liveEvent.create({ data: { sessionId, level: action === "kill" ? "error" : "info", kind: "request", message: `Operator requested ${action}.` } });
  return { requested: action };
}

export async function sessionDetail(sessionId: string) {
  const s = await prisma.liveSession.findUnique({
    where: { id: sessionId },
    include: {
      account: true,
      orders: { orderBy: { createdAt: "desc" }, take: 50 },
      events: { orderBy: { createdAt: "desc" }, take: 100 },
    },
  });
  if (!s) throw new LiveError("Live session not found", 404);
  const shadow = await prisma.paperSession.findUnique({
    where: { id: s.shadowSessionId },
    select: { barCursor: true, positionSide: true, positionQty: true, lastPrice: true, equity: true, status: true },
  });
  const { account, ...rest } = s;
  return { ...rest, account: publicAccount(account), shadow };
}

/** Called when the last live session for a shadow stops, so it stops evaluating too. */
export async function stopShadowIfDone(sessionId: string) {
  const s = await prisma.liveSession.findUnique({ where: { id: sessionId } });
  if (s?.status === "stopped") {
    await prisma.paperSession.updateMany({ where: { id: s.shadowSessionId, status: "running" }, data: { status: "stopped" } });
  }
}
