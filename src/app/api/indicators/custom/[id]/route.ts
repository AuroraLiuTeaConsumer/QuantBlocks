import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { customIndicatorSchema } from "@/lib/indicators/custom-schema";
import { renameCustomIndicator, usesCustomIndicator } from "@/lib/indicators/custom-usage";
import { graphSource } from "@/lib/strategy/python-source";

type Ctx = { params: Promise<{ id: string }> };

const strategyFields = { id: true, name: true, language: true, customIndicators: true, nodes: true, edges: true, params: true, pythonCode: true } as const;

async function usedBy(id: string) {
  const strategies = await prisma.strategy.findMany({ where: { deletedAt: null }, select: strategyFields, orderBy: { updatedAt: "desc" } });
  return strategies.filter((s) => usesCustomIndicator(s, id));
}

/** Strategies that use the indicator (not in the trash). */
export async function GET(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return NextResponse.json({ usedBy: (await usedBy(id)).map((s) => ({ id: s.id, name: s.name })) });
}

const renameSchema = z.object({ name: customIndicatorSchema.shape.name }).strict();

/**
 * Rename. The id stays, so nothing that refers to it breaks; strategies'
 * copies take the new name too. Recorded backtests keep the names they ran with.
 */
export async function PATCH(req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const parsed = renameSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Enter a name of 1–100 characters." }, { status: 400 });
  const row = await prisma.customIndicator.findUnique({ where: { id } });
  if (!row) return NextResponse.json({ error: "Indicator not found" }, { status: 404 });
  const def = customIndicatorSchema.parse(row.definition);
  const name = parsed.data.name;
  const next = { ...def, name };
  const strategies = await usedBy(id);
  let updated = 0;
  await prisma.$transaction(async (tx) => {
    await tx.customIndicator.update({ where: { id }, data: { definition: next } });
    for (const s of strategies) {
      const patch = renameCustomIndicator(s, id, def.name, name);
      if (!patch) continue;
      // Graph strategies keep generated Python in step with their nodes.
      const synced = patch.nodes !== undefined && s.language === "graph" ? graphSource(patch.nodes, s.edges) : null;
      await tx.strategy.update({
        where: { id: s.id },
        data: JSON.parse(JSON.stringify({ ...patch, ...(synced ? { pythonCode: synced.pythonCode } : {}) })),
      });
      updated++;
    }
  });
  return NextResponse.json({ indicator: next, updatedStrategies: updated });
}

/**
 * Remove from the library. Strategies that use it keep their own copy and
 * keep working; it just can't be added anywhere new. Returns the definition
 * so the client can offer an undo (saving it again restores it).
 */
export async function DELETE(_req: NextRequest, { params }: Ctx) {
  const { id } = await params;
  const row = await prisma.customIndicator.findUnique({ where: { id } });
  if (!row) return NextResponse.json({ error: "Indicator not found" }, { status: 404 });
  await prisma.customIndicator.delete({ where: { id } });
  return NextResponse.json({ deleted: row.definition });
}
