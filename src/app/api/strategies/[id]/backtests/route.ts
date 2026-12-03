import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { runSavedBacktest } from "@/lib/backtest/run-saved";

export async function POST(req: NextRequest, {params}: {params:Promise<{id:string}>}) {
  const {id} = await params;
  const strategy = await prisma.strategy.findFirst({where:{id,deletedAt:null}});
  if (!strategy) return NextResponse.json({error:"Strategy not found"},{status:404});
  return runSavedBacktest(req,strategy);
}
