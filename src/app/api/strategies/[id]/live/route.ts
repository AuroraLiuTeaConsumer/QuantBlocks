import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { liveRoute, jsonBody } from "@/lib/live/http";
import { armSession } from "@/lib/live/service";

export const dynamic = "force-dynamic";

/** Recent live sessions for a strategy, newest first. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return liveRoute(req, async () => ({
    sessions: await prisma.liveSession.findMany({
      where: { strategyId: id },
      orderBy: { createdAt: "desc" },
      take: 10,
      include: { account: { select: { id: true, label: true, venue: true, network: true } } },
    }),
  }));
}

/** Arm a strategy for live trading. Checks the exchange before writing anything. */
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return liveRoute(req, async () => ({ session: await armSession(id, await jsonBody(req)) }));
}
