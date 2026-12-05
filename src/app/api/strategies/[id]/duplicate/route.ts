import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { copyName } from "@/lib/strategy/copy-name";

/**
 * POST — copy a strategy: rules, market, timeframe, account rules, backtest
 * setup and its custom indicator copies, as "<name> (copy)". Backtests,
 * paper and live sessions and AI chats stay with the original.
 */
export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await prisma.strategy.findFirst({ where: { id, deletedAt: null } });
  if (!s) return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
  const names = await prisma.strategy.findMany({ where: { deletedAt: null, name: { startsWith: s.name } }, select: { name: true } });
  const json = (v: Prisma.JsonValue | null) => (v === null ? Prisma.JsonNull : (v as Prisma.InputJsonValue));
  const copy = await prisma.strategy.create({
    data: {
      name: copyName(s.name, names.map((n) => n.name)),
      description: s.description,
      instrument: s.instrument,
      timeframe: s.timeframe,
      nodes: json(s.nodes),
      edges: json(s.edges),
      language: s.language,
      customIndicators: json(s.customIndicators),
      accountRules: json(s.accountRules),
      backtestSettings: json(s.backtestSettings),
      pythonCode: s.pythonCode,
      crossMarketKind: s.crossMarketKind,
      params: json(s.params),
      universe: json(s.universe),
    },
    select: { id: true, name: true },
  });
  return NextResponse.json(copy, { status: 201 });
}
