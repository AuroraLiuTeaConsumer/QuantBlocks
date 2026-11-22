import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isTimeframe, TIMEFRAMES } from "@/lib/market-data/types";
import {
  parseCrossMarketConfig,
  CrossMarketConfigError,
} from "@/lib/strategy/cross-market/config";

const LANGUAGES = ["graph", "python", "cross_market"] as const;
function isLanguage(v: unknown): v is (typeof LANGUAGES)[number] {
  return typeof v === "string" && (LANGUAGES as readonly string[]).includes(v);
}

// GET /api/strategies/:id
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const strategy = await prisma.strategy.findFirst({
    where: { id, deletedAt: null },
  });
  if (!strategy) {
    return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
  }
  return NextResponse.json(strategy);
}

// PUT /api/strategies/:id
export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json();
  const {
    name,
    description,
    timeframe,
    nodes,
    edges,
    language,
    pythonCode,
    crossMarketKind,
    // `params` is already the route's own path-params promise, so the body
    // field is read under a distinct name.
    params: strategyParams,
    universe,
  } = body;

  if (language !== undefined && !isLanguage(language)) {
    return NextResponse.json(
      { error: "Invalid language. Must be one of: " + LANGUAGES.join(", ") },
      { status: 400 },
    );
  }

  if (timeframe !== undefined && !isTimeframe(timeframe)) {
    return NextResponse.json(
      { error: "Invalid timeframe. Must be one of: " + TIMEFRAMES.join(", ") },
      { status: 400 },
    );
  }

  const existing = await prisma.strategy.findFirst({
    where: { id, deletedAt: null },
  });
  if (!existing) {
    return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
  }

  if (timeframe !== undefined && timeframe !== existing.timeframe) {
    const runningSession = await prisma.paperSession.findFirst({
      where: { strategyId: id, status: "running" },
      select: { id: true },
    });
    if (runningSession) {
      return NextResponse.json(
        {
          error: "Stop the active paper-trading session before changing timeframe.",
          sessionId: runningSession.id,
        },
        { status: 409 },
      );
    }
  }

  // Re-validate whenever any part of the cross-market config is touched, or
  // whenever the strategy is (or becomes) a cross-market one: the three fields
  // only make sense together, so validating them in isolation would let an
  // inconsistent trio be saved.
  const effectiveLanguage = language ?? existing.language;
  const touchesCrossMarket =
    crossMarketKind !== undefined || strategyParams !== undefined || universe !== undefined;

  let crossMarket: ReturnType<typeof parseCrossMarketConfig> | null = null;
  if (effectiveLanguage === "cross_market" && (touchesCrossMarket || language !== undefined)) {
    try {
      crossMarket = parseCrossMarketConfig({
        crossMarketKind: crossMarketKind ?? existing.crossMarketKind,
        params: strategyParams ?? existing.params,
        universe: universe ?? existing.universe,
      });
    } catch (err) {
      const message = err instanceof CrossMarketConfigError ? err.message : String(err);
      return NextResponse.json({ error: message }, { status: 400 });
    }
  }

  const strategy = await prisma.strategy.update({
    where: { id },
    data: {
      ...(name !== undefined && { name }),
      ...(description !== undefined && { description }),
      ...(timeframe !== undefined && { timeframe }),
      ...(nodes !== undefined && { nodes }),
      ...(edges !== undefined && { edges }),
      ...(language !== undefined && { language }),
      ...(pythonCode !== undefined && { pythonCode }),
      ...(crossMarket
        ? {
            crossMarketKind: crossMarket.kind,
            params: JSON.parse(JSON.stringify(crossMarket.params)),
            universe: JSON.parse(JSON.stringify(crossMarket.universe)),
            // Keep the column in step with the universe's bar size.
            timeframe: crossMarket.universe.timeframe,
          }
        : {}),
    },
  });

  return NextResponse.json(strategy);
}

/**
 * DELETE /api/strategies/:id
 *
 * Moves the strategy to the trash by stamping `deletedAt`. It disappears from
 * the app but its backtest runs, trades and paper sessions are left untouched,
 * so a restore brings the whole history back.
 *
 * `?permanent=1` removes it and all of that for good — the cascade in the
 * schema does the rest. Only reachable from the trash list in the UI.
 */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const permanent = req.nextUrl.searchParams.get("permanent") === "1";

  const existing = await prisma.strategy.findUnique({ where: { id } });
  if (!existing) {
    return NextResponse.json({ error: "Strategy not found" }, { status: 404 });
  }

  if (permanent) {
    await prisma.strategy.delete({ where: { id } });
    return NextResponse.json({ deleted: true, permanent: true });
  }

  if (existing.deletedAt != null) {
    // Already in the trash — nothing to do, and reporting success keeps a
    // double-click from surfacing a spurious error.
    return NextResponse.json({ deleted: true, deletedAt: existing.deletedAt });
  }

  // Stop any live paper session first. The strategy row survives a soft
  // delete, so without this the session would keep advancing bars for a
  // strategy the user believes is gone. Restoring does not restart it.
  const [, updated] = await prisma.$transaction([
    prisma.paperSession.updateMany({
      where: { strategyId: id, status: "running" },
      data: { status: "stopped" },
    }),
    prisma.strategy.update({
      where: { id },
      data: { deletedAt: new Date() },
    }),
  ]);
  return NextResponse.json({ deleted: true, deletedAt: updated.deletedAt });
}
