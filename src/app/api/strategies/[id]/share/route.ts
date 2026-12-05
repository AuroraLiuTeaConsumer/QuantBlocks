import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { encodeShareCode, sharedStrategy } from "@/lib/strategy/share-code";

/** GET — a portable share code for the strategy (definition only, no results). */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await prisma.strategy.findFirst({ where: { id, deletedAt: null } });
  if (!s) return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
  const shared = sharedStrategy(s);
  return NextResponse.json({ code: encodeShareCode(shared), name: shared.name, customIndicators: shared.customIndicators.length });
}
