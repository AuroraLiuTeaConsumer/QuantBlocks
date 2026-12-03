import { after, NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { runSavedBacktest } from "@/lib/backtest/run-saved";

export async function POST(req: NextRequest, {params}: {params:Promise<{id:string}>}) {
  const {id} = await params;
  const strategy = await prisma.strategy.findFirst({where:{id,deletedAt:null}});
  if (!strategy) return NextResponse.json({error:"Strategy not found"},{status:404});
  if (req.headers.get("prefer") !== "respond-async") return runSavedBacktest(req, strategy);

  // Consume the request before responding. after() runs against this snapshot
  // even when the browser navigates away or the proxy closes its connection.
  const body = await req.text();
  const request = new NextRequest(req.url, {method: "POST", body});
  const run = await prisma.backtestRun.create({
    data: {strategyId: id, status: "queued"},
    select: {id: true, status: true},
  });
  after(async () => {
    try {
      const result = await runSavedBacktest(request, strategy, run.id);
      if (result.ok) return;
      const failure = await result.json();
      throw new Error(failure.error || "Backtest failed");
    } catch (error) {
      // Validation and data-loading errors can occur before the runner updates
      // the row. Preserve more detailed failures already recorded by the runner.
      await prisma.backtestRun.updateMany({
        where: {id: run.id, status: {in: ["queued", "running"]}},
        data: {status: "failed", log: {error: error instanceof Error ? error.message : "Backtest failed"}},
      });
    }
  });
  return NextResponse.json(run, {status: 202});
}
