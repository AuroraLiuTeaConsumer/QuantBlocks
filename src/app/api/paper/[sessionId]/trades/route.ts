import { isCrossMarketPaperState } from "@/lib/paper/cross-market-state";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> },
) {
  const { sessionId } = await params;

  const session = await prisma.paperSession.findUnique({
    where: { id: sessionId },
    select: { id: true, engineState: true },
  });

  if (!session) {
    return NextResponse.json({ error: "Session not found" }, { status: 404 });
  }

  if (isCrossMarketPaperState(session.engineState)) {
    return NextResponse.json(session.engineState.checkpoint.trades);
  }

  const trades = await prisma.paperTrade.findMany({
    where: { sessionId },
    orderBy: { entryTime: "desc" },
  });

  return NextResponse.json(trades);
}
