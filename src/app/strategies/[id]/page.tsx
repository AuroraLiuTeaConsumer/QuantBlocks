import { Prisma } from "@prisma/client";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { StrategyWorkspace } from "@/components/strategy/StrategyWorkspace";
import { readBacktestSettings } from "@/lib/backtest/settings";
import { displayLog } from "@/lib/backtest/downsample";
import { settleIfInterrupted, INTERRUPTED_MESSAGE } from "@/lib/backtest/in-flight";
import { restorePlan } from "@/lib/backtest/latest-run";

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
    include: { builderTurns: {where:{state:{path:["saved"],not:Prisma.AnyNull}},orderBy:{createdAt:"desc"},take:1,select:{id:true,done:true}}, backtests: { where: { mode: "backtest", status: "completed" }, orderBy: { createdAt: "desc" }, take: 1, select: { id: true, status: true, createdAt: true, startTime: true, endTime: true, metrics: true, log: true } } },
  });

  if (!strategy) notFound();

  // Runs started after the shown result: one may still be going (resume it)
  // or have failed (say so instead of passing the older result off as latest).
  const shown = strategy.backtests[0];
  const newer = await prisma.backtestRun.findMany({
    where: { strategyId: id, mode: "backtest", status: { not: "completed" }, ...(shown && { createdAt: { gt: shown.createdAt } }) },
    orderBy: { createdAt: "desc" }, take: 5,
    select: { id: true, status: true, createdAt: true, startTime: true, endTime: true },
  });
  for (const r of newer) if (await settleIfInterrupted(r)) r.status = "failed";
  const plan = restorePlan([...(shown ? [shown] : []), ...newer]);
  const failedLog = plan.failed ? (await prisma.backtestRun.findUnique({ where: { id: plan.failed.id }, select: { log: true } }))?.log : null;
  const failedError = failedLog && typeof failedLog === "object" && "error" in failedLog ? String((failedLog as { error: unknown }).error) : null;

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
        latestBacktest: shown && (logInstrument(shown.log) ?? strategy.instrument) === strategy.instrument ? { ...shown, createdAt: undefined, log: displayLog(shown.log) } : null,
        backtestInFlight: plan.inFlight ? { id: plan.inFlight.id } : null,
        backtestFailed: plan.failed ? { id: plan.failed.id, startTime: plan.failed.startTime, endTime: plan.failed.endTime, error: failedError ?? (plan.failed.status === "failed" ? "Backtest failed" : INTERRUPTED_MESSAGE) } : null,
      }}
    />
  );
}

function logInstrument(log: unknown): string | null {
  const v = log && typeof log === "object" ? (log as { instrument?: unknown }).instrument : null;
  return typeof v === "string" ? v : null;
}
