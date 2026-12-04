import { Prisma } from "@prisma/client";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { StrategyWorkspace } from "@/components/strategy/StrategyWorkspace";
import { readBacktestSettings } from "@/lib/backtest/settings";
import { displayLog } from "@/lib/backtest/downsample";

export const dynamic = "force-dynamic";

export default async function StrategyDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // A trashed strategy is a 404 here: it is restorable from /strategies,
  // not editable in place.
  const strategy = await prisma.strategy.findFirst({
    where: { id, deletedAt: null },
    include: { builderTurns: {where:{state:{path:["saved"],not:Prisma.AnyNull}},orderBy:{createdAt:"desc"},take:1,select:{id:true,done:true}}, backtests: { where: { mode: "backtest", status: "completed" }, orderBy: { createdAt: "desc" }, take: 1, select: { id: true, status: true, startTime: true, endTime: true, metrics: true, log: true } } },
  });

  if (!strategy) notFound();

  return (
    <StrategyWorkspace key={[strategy.id,strategy.instrument,strategy.builderTurns[0]?.id,strategy.builderTurns[0]?.done].join(":")}
      strategy={{
        id: strategy.id,
        name: strategy.name,
        description: strategy.description,
        instrument: strategy.instrument,
        timeframe: strategy.timeframe,
        accountRules:strategy.accountRules,
        backtestSettings: readBacktestSettings(strategy.backtestSettings),
        nodes: strategy.nodes,
        edges: strategy.edges,
        language: strategy.language,
        pythonCode: strategy.pythonCode,
        customIndicators: strategy.customIndicators,
        crossMarketKind: strategy.crossMarketKind,
        params: strategy.params,
        universe: strategy.universe,
        // The full log can be >1 MB (one equity point per bar); the page only draws it.
        // A run on a market the strategy has since switched away from is not shown.
        latestBacktest: strategy.backtests[0] && (logInstrument(strategy.backtests[0].log) ?? strategy.instrument) === strategy.instrument ? { ...strategy.backtests[0], log: displayLog(strategy.backtests[0].log) } : null,
      }}
    />
  );
}

function logInstrument(log: unknown): string | null {
  const v = log && typeof log === "object" ? (log as { instrument?: unknown }).instrument : null;
  return typeof v === "string" ? v : null;
}
