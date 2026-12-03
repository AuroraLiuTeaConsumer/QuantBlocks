import { advanceCrossMarketPaper } from "@/lib/paper/cross-market";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { toSnapshot } from "@/lib/paper/engine";
import type { SessionRow } from "@/lib/paper/engine";
import { forceClose } from "@/lib/strategy/engine";
import type { EngineState, Bar } from "@/lib/strategy/engine";
import type { Prisma } from "@prisma/client";
import { recordPaperBar } from "@/lib/paper/metrics";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await params;

  const current = await prisma.paperSession.findUnique({ where: { id: sessionId } });
  if (current?.mode === "live-shadow") {
    return NextResponse.json({ error: "This session drives live trading. Use the live trading controls instead." }, { status: 409 });
  }
  if (current?.mode === "cross-market-poll") {
    try {
      const stopped = await advanceCrossMarketPaper(sessionId, true);
      return stopped ? NextResponse.json(toSnapshot(stopped)) : NextResponse.json({ error: "Session not found" }, { status: 404 });
    } catch (error) {
      return NextResponse.json({ error: error instanceof Error ? error.message : "Unable to close portfolio" }, { status: 503 });
    }
  }

  return prisma.$transaction(async (tx) => {
    // Use the same session-first lock order as advanceSession. Read only after
    // acquiring the lock so a concurrent advance cannot be overwritten by a
    // stop computed from stale position/equity state.
    await tx.$queryRaw`SELECT "id" FROM "PaperSession" WHERE "id" = ${sessionId} FOR UPDATE`;
    const session = await tx.paperSession.findUnique({
      where: { id: sessionId },
    });

    if (!session) {
      return NextResponse.json({ error: "Session not found" }, { status: 404 });
    }

    if (session.status !== "running") {
      return NextResponse.json(
        { error: `Cannot stop session with status "${session.status}"` },
        { status: 400 },
      );
    }

    // Force-close any open position via the engine
    const engineState = session.engineState as unknown as EngineState | null;
    let updateData: Record<string, unknown> = { status: "stopped" };

    if (engineState?.position) {
      const bar: Bar = {
        timeSec: Math.floor(Date.now() / 1000),
        open: session.lastPrice,
        high: session.lastPrice,
        low: session.lastPrice,
        close: session.lastPrice,
      };
      const previousEquity = engineState.equity;
      const { state: closedState, event } = forceClose(engineState, bar);
      if (event?.kind === "CLOSED") {
        // recordPaperBar (not recordPaperClose) so the equity swing from the
        // forced position close is captured in returnSum/maxDrawdownPct for
        // Sharpe, Sortino, and Calmar — not just the trade win/loss counters.
        closedState.performance = recordPaperBar(
          closedState.performance,
          closedState.initialEquity,
          previousEquity,
          closedState.equity,
          session.lastPrice,
          [event.pnl],
        );
      }

      updateData = {
        status: "stopped",
        equity: closedState.equity,
        realizedPnl: closedState.realizedPnl,
        unrealizedPnl: 0,
        positionSide: null,
        positionQty: 0,
        positionEntryPrice: null,
        positionOpenedAt: null,
        engineState: JSON.parse(JSON.stringify(closedState)) as Prisma.InputJsonValue,
      };

      // Update the existing open PaperTrade record with exit data.
      // forceClose always closes a position that was opened in a previous poll,
      // so the open record already exists in DB (exitTime IS NULL). We update it
      // in place rather than creating a duplicate closed record.
      if (event && event.kind === "CLOSED") {
        await tx.paperTrade.updateMany({
          where: { sessionId, exitTime: null },
          data: {
            exitTime: new Date(event.timeSec * 1000),
            exitPrice: event.exitPrice,
            pnl: event.pnl,
          },
        });
      }
    }

    const updated = await tx.paperSession.update({
      where: { id: sessionId },
      data: { ...updateData, replaySpeed: null, replayUntil: null },
    });

    return NextResponse.json(toSnapshot(updated as unknown as SessionRow));
  });
}
