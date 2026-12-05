/**
 * Backtests run in the background of the server process that started them
 * (`after()`), so a restart cuts them off and leaves the row "queued" or
 * "running" for good. Nothing would ever finish it, and the workspace would
 * keep showing an older result as if it were the latest.
 *
 * A run counts as interrupted when it is still unfinished, was created before
 * this server process started, and this process is not running it (a retry
 * can pick up an older row). Those rows are closed as failed with a message
 * that says what happened.
 */
import { prisma } from "@/lib/prisma";

type Registry = { boot: number; running: Set<string> };
const g = globalThis as typeof globalThis & { __qbBacktestRuns?: Registry };
// globalThis survives dev hot reloads; a real restart starts a fresh registry.
// `boot` is when this server process started, not when this module first loaded.
const registry: Registry = (g.__qbBacktestRuns ??= { boot: Date.now() - process.uptime() * 1000, running: new Set() });

export const INTERRUPTED_MESSAGE = "This backtest was interrupted because the server restarted before it finished. Run it again.";

/** Mark a run as being worked on by this process until `done` is called. */
export function trackRun(id: string): () => void {
  registry.running.add(id);
  return () => { registry.running.delete(id); };
}

export function isInterrupted(run: { id: string; status: string; createdAt: Date }, now = registry): boolean {
  return (run.status === "queued" || run.status === "running")
    && run.createdAt.getTime() < now.boot
    && !now.running.has(run.id);
}

/** Close an interrupted run as failed. Returns true when it was interrupted. */
export async function settleIfInterrupted(run: { id: string; status: string; createdAt: Date }): Promise<boolean> {
  if (!isInterrupted(run)) return false;
  await prisma.backtestRun.updateMany({
    where: { id: run.id, status: { in: ["queued", "running"] } },
    data: { status: "failed", log: { error: INTERRUPTED_MESSAGE } },
  });
  return true;
}

/** For tests: a registry with a given start time. */
export function testRegistry(boot: number, running: string[] = []): Registry {
  return { boot, running: new Set(running) };
}
