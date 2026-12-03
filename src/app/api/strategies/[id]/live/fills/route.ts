import type { NextRequest } from "next/server";
import { liveRoute } from "@/lib/live/http";
import { prisma } from "@/lib/prisma";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return liveRoute(req, () =>
    prisma.liveOrder.findMany({
      where: { session: { strategyId: id }, filledQty: { gt: 0 } },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        side: true,
        filledQty: true,
        avgPrice: true,
        updatedAt: true,
        session: {
          select: {
            instrument: true,
            venueSymbol: true,
            timeframe: true,
            account: { select: { venue: true, network: true } },
          },
        },
      },
    }),
  );
}
