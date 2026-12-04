import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { toSnapshot } from "@/lib/paper/engine";
import type { SessionRow } from "@/lib/paper/engine";

/**
 * GET /api/strategies/:id/paper/session
 *
 * Returns the most recent running or stopped paper session for a strategy,
 * so the UI can auto-resume on page load without the user having to click Start.
 *
 * 200 — session snapshot
 * 404 — no active session (strategy never started, or was reset to idle)
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;

  // Sessions on a market the strategy has since switched away from are not
  // restored (their trades and cursor belong to the old market). A running
  // session blocks the switch, so only stopped ones are affected.
  const strategy = await prisma.strategy.findFirst({ where: { id }, select: { instrument: true, crossMarketKind: true } });
  if (!strategy) return NextResponse.json(null, { status: 404 });
  const session = await prisma.paperSession.findFirst({
    // "error" is included so a session that died on a bad Python script is
    // still found on reload: the panel shows why it stopped instead of
    // silently reverting to idle.
    where: { strategyId: id, status: { in: ["running", "stopped", "error"] }, mode: { not: "live-shadow" },
      ...(strategy.crossMarketKind ? {} : { OR: [{ status: "running" }, { instrument: strategy.instrument }] }) },
    orderBy: { updatedAt: "desc" },
  });

  if (!session) {
    return NextResponse.json(null, { status: 404 });
  }

  return NextResponse.json(toSnapshot(session as unknown as SessionRow));
}
