#!/usr/bin/env tsx
/**
 * Live trading worker — the ONLY process that sends orders to an exchange.
 *
 * Every CYCLE_MS, for each active live session:
 *   1. advance the strategy's shadow paper session from closed candles
 *   2. run one executor cycle (reconcile the exchange position to the target)
 *
 * A Postgres advisory lock makes sure only one worker runs, so two processes
 * can never trade the same session. The UI treats a session whose
 * `lastCycleAt` is older than ~30 s as "worker not running".
 *
 * Requires LIVE_TRADING_ENABLED=true and LIVE_SECRETS_KEY. Run with
 * `npm run live:worker`. See docs/LIVE_TRADING.md.
 */

import "./load-env";

import pg from "pg";
import { prisma } from "../../lib/prisma";
import { liveTradingEnabled } from "../../lib/live/config";
import { loadSecretsKey } from "../../lib/live/secrets";
import { runCycle } from "../../lib/live/executor";
import { PrismaLiveStore } from "../../lib/live/store";
import { advanceShadow } from "../../lib/live/shadow";
import { openVenue, stopShadowIfDone } from "../../lib/live/service";
import type { ExecutionVenue } from "../../lib/live/types";

const CYCLE_MS = 5_000;
const LOCK_KEY = 0x71625f6c; // "qb_l"

if (!liveTradingEnabled()) {
  console.error("[live-worker] LIVE_TRADING_ENABLED is not true; refusing to start.");
  process.exit(1);
}
loadSecretsKey(); // fail fast on a missing or malformed key

const store = new PrismaLiveStore(prisma);
const venues = new Map<string, ExecutionVenue>();
let stopping = false;
let cycleRunning: Promise<void> | null = null;

async function venueFor(accountId: string): Promise<ExecutionVenue> {
  const cached = venues.get(accountId);
  if (cached) return cached;
  const account = await prisma.liveAccount.findUniqueOrThrow({ where: { id: accountId } });
  const venue = openVenue(account);
  venues.set(accountId, venue);
  return venue;
}

async function recordError(sessionId: string, previous: string | null, message: string) {
  await prisma.liveSession.update({ where: { id: sessionId }, data: { lastError: message, lastCycleAt: new Date() } }).catch(() => undefined);
  if (previous !== message) {
    await store.addEvent(sessionId, "error", "cycle-error", message).catch(() => undefined);
  }
}

async function tick(): Promise<void> {
  const sessions = await prisma.liveSession.findMany({ where: { status: { not: "stopped" } }, orderBy: { createdAt: "asc" } });
  for (const s of sessions) {
    if (stopping) return;
    try {
      const adv = await advanceShadow(s.shadowSessionId);
      if (adv.kind === "gap" && !["halted", "stopping"].includes(s.status)) {
        const reason = `Market data gap: ${adv.message}`;
        await prisma.liveSession.update({ where: { id: s.id }, data: { status: "halted", haltReason: reason } });
        await store.addEvent(s.id, "error", "halted", reason);
      }
      if (adv.kind === "skipped" && (adv.reason === "python-error" || adv.reason === "compile-error") && !["halted", "stopping"].includes(s.status)) {
        const message = adv.reason === "python-error" ? adv.message : "The strategy graph no longer compiles.";
        const reason = `Strategy failed to evaluate: ${message}`;
        await prisma.liveSession.update({ where: { id: s.id }, data: { status: "halted", haltReason: reason } });
        await store.addEvent(s.id, "error", "halted", reason);
      }
      const venue = await venueFor(s.accountId);
      const out = await runCycle(s.id, { store, venue });
      if (out.kind === "done" && out.status === "stopped") await stopShadowIfDone(s.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`[live-worker] session ${s.id}: ${message}`);
      await recordError(s.id, s.lastError, message);
    }
  }
}

async function loop(): Promise<void> {
  while (!stopping) {
    const started = Date.now();
    cycleRunning = tick().catch((err) => console.error("[live-worker] tick failed:", err instanceof Error ? err.message : err));
    await cycleRunning;
    cycleRunning = null;
    const wait = Math.max(250, CYCLE_MS - (Date.now() - started));
    await new Promise((r) => setTimeout(r, wait));
  }
}

async function main(): Promise<void> {
  // Session-level advisory lock on a dedicated connection: held for the life
  // of this process and released automatically if it dies.
  const lockClient = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await lockClient.connect();
  const { rows } = await lockClient.query<{ ok: boolean }>("SELECT pg_try_advisory_lock($1) AS ok", [LOCK_KEY]);
  if (!rows[0]?.ok) {
    console.error("[live-worker] another live worker holds the lock; exiting.");
    await lockClient.end();
    process.exit(1);
  }

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    console.log("[live-worker] shutting down after the current cycle…");
    await cycleRunning;
    for (const v of venues.values()) await v.close().catch(() => undefined);
    await lockClient.end().catch(() => undefined);
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());

  console.log(`[live-worker] started; cycle every ${CYCLE_MS / 1000}s`);
  await loop();
}

void main().catch((err) => {
  console.error("[live-worker] fatal:", err);
  process.exit(1);
});
