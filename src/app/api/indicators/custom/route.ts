import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { customIndicatorSchema } from "@/lib/indicators/custom-schema";
import { pythonEnabled } from "@/lib/python/run-strategy";
export async function GET() {
  return NextResponse.json({
    indicators: (await prisma.customIndicator.findMany({ orderBy: { updatedAt: "desc" } })).map(
      (r) => r.definition,
    ),
    pythonEnabled: pythonEnabled(),
  });
}
export async function POST(req: NextRequest) {
  const parsed = customIndicatorSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: parsed.error.message }, { status: 400 });
  const def = parsed.data;
  // Updating a library definition never changes attached strategy snapshots.
  await prisma.customIndicator.upsert({
    where: { id: def.id },
    create: { id: def.id, definition: def },
    update: { definition: def },
  });
  return NextResponse.json(def);
}
