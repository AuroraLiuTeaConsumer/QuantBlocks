import {accountRulesSchema} from "@/lib/strategy/account-rules";
import { backtestSettingsSchema } from "@/lib/backtest/settings";
import { assertTradableInstrument, MarketNotTradableError } from "@/lib/market-data/binance-futures";
import {readPythonRules} from "@/lib/python/read-rules";
import { graphSource } from "@/lib/strategy/python-source";
import { customIndicatorsSchema } from "@/lib/indicators/custom-schema";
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
  const risk=body.accountRules===undefined?null:accountRulesSchema.safeParse(body.accountRules);
  if(risk && !risk.success)return NextResponse.json({error:risk.error.message},{status:400});
  // Backtest setup (capital, costs, period, hold-out) only shapes the next
  // run, so unlike rule edits it is allowed while a session is running.
  const setup=body.backtestSettings===undefined?null:backtestSettingsSchema.safeParse(body.backtestSettings);
  if(setup && !setup.success)return NextResponse.json({error:setup.error.issues.map((i)=>i.message).join("; ")},{status:400});
  const {
    name,
    description,
    timeframe,
    nodes,
    edges,
    language,
    pythonCode,
    customIndicators,
    crossMarketKind,
    // `params` is already the route's own path-params promise, so the body
    // field is read under a distinct name.
    params: strategyParams,
    universe,
    instrument,
  } = body;
  if (instrument !== undefined && (typeof instrument !== "string" || instrument.length > 40))
    return NextResponse.json({ error: "Invalid market" }, { status: 400 });

  const parsedIndicators = customIndicators === undefined ? null : customIndicatorsSchema.safeParse(customIndicators);
  if (parsedIndicators && !parsedIndicators.success) return NextResponse.json({error:parsedIndicators.error.message},{status:400});
  if (pythonCode !== undefined && (typeof pythonCode !== "string" || pythonCode.length > 50000)) return NextResponse.json({error:"Python source must be a string up to 50,000 characters"},{status:400});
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

  const marketChange = instrument !== undefined && instrument !== existing.instrument;
  if (marketChange && existing.language === "cross_market")
    return NextResponse.json({ error: "Cross-market strategies choose their markets in the universe settings." }, { status: 400 });
  if (risk || marketChange || (timeframe !== undefined && timeframe !== existing.timeframe) ||
      (language !== undefined && language !== existing.language) ||
      nodes !== undefined || edges !== undefined || customIndicators !== undefined || pythonCode !== undefined ||
      universe !== undefined || strategyParams !== undefined || crossMarketKind !== undefined) {
    // Includes live-trading shadow sessions: editing a strategy that is
    // trading real money would change its behaviour mid-position.
    const runningSession = await prisma.paperSession.findFirst({
      where: { strategyId: id, status: "running" },
      select: { id: true, mode: true },
    });
    if (runningSession) {
      return NextResponse.json(
        {
          error: runningSession.mode === "live-shadow"
            ? "Stop live trading for this strategy before changing markets, strategy settings or timeframe."
            : "Stop the active paper-trading session before changing markets, strategy settings or timeframe.",
          sessionId: runningSession.id,
        },
        { status: 409 },
      );
    }
  }

  if (marketChange) {
    try {
      await assertTradableInstrument(instrument);
    } catch (e) {
      if (e instanceof MarketNotTradableError) return NextResponse.json({ error: e.message }, { status: e.status });
      throw e;
    }
  }

  // Re-validate whenever any part of the cross-market config is touched, or
  // whenever the strategy is (or becomes) a cross-market one: the three fields
  // only make sense together, so validating them in isolation would let an
  // inconsistent trio be saved.
  const effectiveLanguage = language ?? (pythonCode!==undefined ? "python" : existing.language);
  const touchesCrossMarket =
    customIndicators !== undefined || crossMarketKind !== undefined || strategyParams !== undefined || universe !== undefined;

  let crossMarket: ReturnType<typeof parseCrossMarketConfig> | null = null;
  if (effectiveLanguage === "cross_market" && (touchesCrossMarket || language !== undefined)) {
    try {
      crossMarket = parseCrossMarketConfig({
        customIndicators: customIndicators ?? existing.customIndicators,
        crossMarketKind: crossMarketKind ?? existing.crossMarketKind,
        params: strategyParams ?? existing.params,
        universe: universe ?? existing.universe,
      });
    } catch (err) {
      const message = err instanceof CrossMarketConfigError ? err.message : String(err);
      return NextResponse.json({ error: message }, { status: 400 });
    }
  }

  let synced;
  if(effectiveLanguage!=="cross_market" && (pythonCode!==undefined || nodes!==undefined || edges!==undefined || language!==undefined)){
    if(language==="graph" && existing.language==="python" && nodes===undefined && !(await readPythonRules(existing.pythonCode??"")))
      return NextResponse.json({error:"This Python source cannot be represented as a graph. Your code is preserved."},{status:422});
    try {
      const source=pythonCode ?? (effectiveLanguage==="python" && nodes===undefined && edges===undefined ? existing.pythonCode??undefined : undefined);
      synced=source===undefined?graphSource(nodes??existing.nodes,edges??existing.edges):{pythonCode:source,...(await readPythonRules(source)??{nodes:[],edges:[]})};
    }
    catch {return NextResponse.json({error:"Invalid strategy rules"},{status:400});}
  }
  const strategy = await prisma.strategy.update({
    where: { id },
    data: {
      ...(risk?.success && {accountRules:risk.data}),
      ...(setup?.success && {backtestSettings:setup.data}),
      ...(name !== undefined && { name }),
      ...(marketChange && { instrument }),
      ...(description !== undefined && { description }),
      ...(timeframe !== undefined && { timeframe }),
      ...(nodes !== undefined && { nodes }),
      ...(edges !== undefined && { edges }),
      ...((language !== undefined || pythonCode!==undefined) && { language:effectiveLanguage }),
      ...(pythonCode !== undefined && { pythonCode }),
      ...(synced ? JSON.parse(JSON.stringify(synced)) : {}),
      ...(parsedIndicators?.success && { customIndicators: parsedIndicators.data }),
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

  // Live sessions hold real positions and are the audit trail for real
  // orders: an active one blocks any delete, and any history blocks purging.
  const liveActive = await prisma.liveSession.count({ where: { strategyId: id, status: { not: "stopped" } } });
  if (liveActive > 0) {
    return NextResponse.json({ error: "Stop live trading for this strategy before deleting it." }, { status: 409 });
  }
  if (permanent && (await prisma.liveSession.count({ where: { strategyId: id } })) > 0) {
    return NextResponse.json({ error: "This strategy has live trading history and cannot be permanently deleted." }, { status: 409 });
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
