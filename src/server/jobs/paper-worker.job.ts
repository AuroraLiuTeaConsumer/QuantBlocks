#!/usr/bin/env tsx

// Load .env before any imports that read process.env
import "./load-env";

import { prisma } from "../../lib/prisma";
import { getRedisPublisher, createRedisSubscriber, setWorkerHeartbeat, clearWorkerHeartbeat } from "../../lib/redis/client";
import { candleChannel, sessionChannel, decodeCandleMsg } from "../../lib/redis/channels";
import { getActiveSessions, getWorkerSubscriptions } from "../../lib/paper/registry";
import { advanceSession } from "../../lib/paper/advance";
import type { LastBar } from "../../lib/paper/advance";
import { runReplayPump } from "../../lib/paper/replay";
import { getTimescaleRepo } from "../../lib/market-data/storage/timescale.repo";
import { contiguousBars } from "../../lib/market-data/live/ordered-bars";
import { resolveInstrument, isTimeframe, TIMEFRAME_MS } from "../../lib/market-data/types";
import type { Exchange, Timeframe } from "../../lib/market-data/types";

const CATCH_UP_LIMIT = 50;

const subscriber = createRedisSubscriber();
const publisher = getRedisPublisher();

const subscribedChannels = new Set<string>();

// Tracks in-flight replay pumps; keyed by sessionId.
const activePumps = new Map<string, Promise<void>>();

// Notification callback passed to the replay pump.
const notifyFn = (
  id: string,
  type: string,
  lastBar?: LastBar | null,
  bars?: LastBar[],
  updatedAt?: Date,
): void => {
  if (type === "advanced") {
    publishAdvanced(id, updatedAt ?? new Date(), lastBar ?? null, bars ?? []);
  } else {
    publisher
      .publish(sessionChannel(id), JSON.stringify({ v: 1, type, updatedAt: new Date() }))
      .catch((err: unknown) => {
        console.warn("[paper-worker] notifyFn error:", err instanceof Error ? err.message : String(err));
      });
  }
};

// Tracks in-flight advanceSession calls so shutdown can drain them.
let inFlight = 0;
let drainResolve: (() => void) | null = null;

function trackStart(): void { inFlight++; }
function trackEnd(): void {
  inFlight--;
  if (inFlight === 0 && drainResolve) {
    drainResolve();
    drainResolve = null;
  }
}
function drainInFlight(): Promise<void> {
  if (inFlight === 0) return Promise.resolve();
  return new Promise((resolve) => { drainResolve = resolve; });
}

function publishAdvanced(
  sessionId: string,
  updatedAt: Date,
  lastBar: LastBar | null,
  bars: LastBar[],
): void {
  publisher
    .publish(
      sessionChannel(sessionId),
      JSON.stringify({ v: 1, type: "advanced", updatedAt, lastBar, bars }),
    )
    .catch((err: unknown) => {
      console.warn("[paper-worker] publish error:", err instanceof Error ? err.message : String(err));
    });
}

async function syncSubscriptions(): Promise<void> {
  let subs: Array<{ exchange: string; symbol: string; timeframe: string }>;
  try {
    subs = await getWorkerSubscriptions();
  } catch (err) {
    console.warn("[paper-worker] syncSubscriptions error:", err instanceof Error ? err.message : String(err));
    return;
  }

  const desired = new Set(subs.map((s) => candleChannel(s.exchange, s.symbol, s.timeframe)));

  const toAdd = [...desired].filter((ch) => !subscribedChannels.has(ch));
  const toRemove = [...subscribedChannels].filter((ch) => !desired.has(ch));

  if (toAdd.length > 0) {
    await subscriber.subscribe(...toAdd);
    for (const ch of toAdd) subscribedChannels.add(ch);
    console.log("[paper-worker] subscribed:", toAdd);
  }

  if (toRemove.length > 0) {
    await subscriber.unsubscribe(...toRemove);
    for (const ch of toRemove) subscribedChannels.delete(ch);
    console.log("[paper-worker] unsubscribed:", toRemove);
  }
}

subscriber.on("message", async (_channel: string, raw: string) => {
  try {
    const msg = decodeCandleMsg(raw);
    if (!msg) return;

    const { exchange, symbol, timeframe } = msg;
    const sessionIds = await getActiveSessions(exchange, symbol, timeframe);


    for (const sessionId of sessionIds) {
      trackStart();
      try {
        // advanceSession is the single source of truth for concurrency — the
        // sweep and this handler may race the same session; the optimistic lock
        // in advanceSession ensures only one writer wins per bar.
        const session=await prisma.paperSession.findUnique({where:{id:sessionId}});
        if(!session || !isTimeframe(timeframe))continue;
        const candles=await getTimescaleRepo().queryCandles({
          exchange: exchange as Exchange, symbol, timeframe,
          startTime:new Date((session.barCursor?.getTime() ?? 0)+1),
          endTime:new Date(msg.openTime+1),limit:CATCH_UP_LIMIT,
        });
        const result = await advanceSession(sessionId, contiguousBars(candles, session.barCursor, TIMEFRAME_MS[timeframe]));
        if (result.kind === "advanced") {
          publishAdvanced(sessionId, result.updatedAt, result.lastBar, result.bars);
        }
      } catch (err) {
        console.warn("[paper-worker] advanceSession error for", sessionId, ":", err instanceof Error ? err.message : String(err));
      } finally {
        trackEnd();
      }
    }
  } catch (err) {
    console.warn("[paper-worker] message handler error:", err instanceof Error ? err.message : String(err));
  }
});

async function catchUpSweep(): Promise<void> {
  let sessions: Awaited<ReturnType<typeof prisma.paperSession.findMany>>;
  try {
    sessions = await prisma.paperSession.findMany({
      where: { status: "running", mode: "worker", replaySpeed: null },
    });
  } catch (err) {
    console.warn("[paper-worker] catchUpSweep query error:", err instanceof Error ? err.message : String(err));
    return;
  }

  const repo = getTimescaleRepo();

  for (const session of sessions) {
    try {
      const mapping = resolveInstrument(session.instrument);
      if (!mapping) continue;

      if (!isTimeframe(session.timeframe)) continue;

      const candles = await repo.queryCandles({
        exchange: mapping.exchange as Exchange,
        symbol: mapping.symbol,
        timeframe: session.timeframe as Timeframe,
        startTime: new Date((session.barCursor?.getTime() ?? 0) + 1),
        endTime: new Date(),
        limit: CATCH_UP_LIMIT,
      });

      if (candles.length === 0) {
        continue;
      }

      if (candles.length === CATCH_UP_LIMIT) {
        console.log(`[paper-worker] session ${session.id} is catching up (${CATCH_UP_LIMIT} bars fetched, more pending)`);
      }

      const bars = candles.map((c) => ({
        openTime: c.openTime,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume,
      }));

      trackStart();
      try {
        const result = await advanceSession(session.id, contiguousBars(bars, session.barCursor, TIMEFRAME_MS[session.timeframe]));
        if (result.kind === "advanced") {
          publishAdvanced(session.id, result.updatedAt, result.lastBar, result.bars);
        }
      } finally {
        trackEnd();
      }
    } catch (err) {
      console.warn("[paper-worker] catchUpSweep session error", session.id, ":", err instanceof Error ? err.message : String(err));
    }
  }
}

async function syncReplayPumps(): Promise<void> {
  let sessions: Array<{ id: string }>;
  try {
    sessions = await prisma.paperSession.findMany({
      where: { status: "running", mode: "worker", replaySpeed: { not: null } },
      select: { id: true },
    });
  } catch (err) {
    console.warn("[paper-worker] syncReplayPumps error:", err instanceof Error ? err.message : String(err));
    return;
  }

  for (const { id } of sessions) {
    if (!activePumps.has(id)) {
      const pump = runReplayPump(id, notifyFn).finally(() => activePumps.delete(id));
      activePumps.set(id, pump);
    }
  }
}

void syncSubscriptions();
void syncReplayPumps();
const syncInterval = setInterval(() => { void syncSubscriptions(); void syncReplayPumps(); }, 10_000);

void catchUpSweep();
const sweepInterval = setInterval(() => { void catchUpSweep(); }, 30_000);

void setWorkerHeartbeat();
const heartbeatInterval = setInterval(() => { void setWorkerHeartbeat(); }, 10_000);

async function shutdown(): Promise<void> {
  clearInterval(syncInterval);
  clearInterval(sweepInterval);
  clearInterval(heartbeatInterval);
  await clearWorkerHeartbeat();
  await drainInFlight();
  await subscriber.quit();
  await prisma.$disconnect();
  process.exit(0);
}

process.on("SIGTERM", () => { void shutdown(); });
process.on("SIGINT", () => { void shutdown(); });

console.log("[paper-worker] started");
