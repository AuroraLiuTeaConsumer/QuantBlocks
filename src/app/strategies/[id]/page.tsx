import { notFound, redirect } from "next/navigation";
import { prisma } from "@/lib/prisma";
import { StrategyWorkspace } from "@/components/strategy/StrategyWorkspace";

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
  });

  if (!strategy) notFound();

  // This workspace is built around one instrument: one chart, one graph, one
  // paper session. A cross-market strategy has none of those, so it belongs on
  // its own page — a bookmark or an old link should land there rather than on
  // an editor that cannot represent it.
  if (strategy.language === "cross_market") redirect("/cross-market");

  return (
    <StrategyWorkspace
      strategy={{
        id: strategy.id,
        name: strategy.name,
        description: strategy.description,
        instrument: strategy.instrument,
        timeframe: strategy.timeframe,
        nodes: strategy.nodes,
        edges: strategy.edges,
        language: strategy.language,
        pythonCode: strategy.pythonCode,
      }}
    />
  );
}
