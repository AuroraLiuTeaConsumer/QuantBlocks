import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

/**
 * POST /api/strategies/:id/restore
 *
 * Brings a trashed strategy back by clearing `deletedAt`. Its backtest runs
 * and paper sessions were never removed, so they come back with it.
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const existing = await prisma.strategy.findUnique({ where: { id } });
  if (!existing) {
    return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
  }
  if (existing.deletedAt == null) {
    // Already live — treat as success so a double-click is harmless.
    return NextResponse.json(existing);
  }

  const restored = await prisma.strategy.update({
    where: { id },
    data: { deletedAt: null },
  });
  return NextResponse.json(restored);
}
