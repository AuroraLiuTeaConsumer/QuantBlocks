import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { displayLog } from "@/lib/backtest/downsample";
import { settleIfInterrupted } from "@/lib/backtest/in-flight";

// GET /api/backtests/:runId
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ runId: string }> },
) {
  const { runId } = await params;
  let run = await prisma.backtestRun.findUnique({ where: { id: runId } });
  if (!run) {
    return NextResponse.json({ error: "Backtest run not found" }, { status: 404 });
  }
  // A run a server restart cut off would otherwise poll as "running" forever.
  if (await settleIfInterrupted(run)) run = await prisma.backtestRun.findUniqueOrThrow({ where: { id: runId } });
  // `?display=1`: the workspace only draws the curve, so send a display-sized one.
  if (req.nextUrl.searchParams.get("display") === "1") return NextResponse.json({ ...run, log: displayLog(run.log) });
  return NextResponse.json(run);
}
