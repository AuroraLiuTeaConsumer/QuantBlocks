import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { reviewStrategy } from "@/lib/ai/strategy-review";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const strategy = await prisma.strategy.findFirst({ where: { id, deletedAt: null } });
  if (!strategy) return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
  const body = await req.json().catch(() => ({}));
  try {
    return NextResponse.json(
      await reviewStrategy(strategy, body?.lang === "zh", body?.ai === true),
    );
  } catch {
    return NextResponse.json({ error: "Static review unavailable" }, { status: 503 });
  }
}
