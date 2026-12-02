import { NextResponse } from "next/server";
import { readPortfolioSource } from "@/lib/strategy/cross-market/read-source";
import { opaquePortfolioMessage } from "@/lib/strategy/cross-market/python-source";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  if (typeof body?.code !== "string" || body.code.length > 50000)
    return NextResponse.json({ error: "Invalid Python source" }, { status: 400 });
  try {
    const graph = await readPortfolioSource(body.code);
    if (graph) return NextResponse.json({ graph });
    return NextResponse.json({ error: opaquePortfolioMessage }, { status: 422 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Invalid portfolio" },
      { status: 422 },
    );
  }
}
