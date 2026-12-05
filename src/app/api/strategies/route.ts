import {accountRulesSchema} from "@/lib/strategy/account-rules";
import { customIndicatorsSchema } from "@/lib/indicators/custom-schema";
import { chatTitle } from "@/lib/ai/chat-title";
import { backtestSettingsSchema } from "@/lib/backtest/settings";
import {readPythonRules} from "@/lib/python/read-rules";
import { graphSource } from "@/lib/strategy/python-source";
import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isTimeframe, TIMEFRAMES, INSTRUMENT_MAP, resolveInstrument } from "@/lib/market-data/types";
import { assertTradableInstrument, MarketNotTradableError } from "@/lib/market-data/binance-futures";
import { isOptionSymbol, optionUnsupportedMessage } from "@/lib/market-data/binance-options";
import { enrichStrategies } from "@/lib/portfolio/enrich";
import { readSummary, summarizeBacktestLog } from "@/lib/backtest/summary";
import {
  parseCrossMarketConfig,
  CrossMarketConfigError,
} from "@/lib/strategy/cross-market/config";


const LANGUAGES = ["graph", "python", "cross_market"] as const;
type StrategyLanguage = (typeof LANGUAGES)[number];
function isLanguage(v: unknown): v is StrategyLanguage {
  return typeof v === "string" && (LANGUAGES as readonly string[]).includes(v);
}

// POST /api/strategies — create a new strategy
export async function POST(req: NextRequest) {
  const body = await req.json();
  const risk=body.accountRules===undefined?null:accountRulesSchema.safeParse(body.accountRules);
  if(risk && !risk.success)return NextResponse.json({error:risk.error.message},{status:400});
  // Optional on create (used by imports): validated like a save would.
  const indicators = body.customIndicators === undefined ? null : customIndicatorsSchema.safeParse(body.customIndicators);
  if (indicators && !indicators.success) return NextResponse.json({ error: "Invalid custom indicators: " + indicators.error.issues[0]?.message }, { status: 400 });
  const setup = body.backtestSettings === undefined ? null : backtestSettingsSchema.safeParse(body.backtestSettings);
  if (setup && !setup.success) return NextResponse.json({ error: "Invalid backtest setup: " + setup.error.issues.map((i) => i.message).join("; ") }, { status: 400 });
  const {
    name,
    description,
    timeframe,
    nodes,
    edges,
    instrument,
    language,
    pythonCode,
    crossMarketKind,
    params,
    universe,
  } = body;

  if (!name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }

  if (timeframe != null && !isTimeframe(timeframe)) {
    return NextResponse.json(
      { error: "Invalid timeframe. Must be one of: " + TIMEFRAMES.join(", ") },
      { status: 400 },
    );
  }

  // A cross-market strategy trades a universe, not an instrument, so the
  // instrument field is not meaningful for it and is left at its default.
  if (language !== "cross_market" && instrument != null) {
    if (typeof instrument === "string" && isOptionSymbol(instrument))
      return NextResponse.json({ error: optionUnsupportedMessage(instrument) }, { status: 422 });
    if (typeof instrument !== "string" || !resolveInstrument(instrument))
      return NextResponse.json({ error: "Invalid market. Use a Binance futures market such as BTC-PERP." }, { status: 400 });
    // Only fixed-map markets skip the exchange check; any other Binance
    // perpetual must be listed and trading.
    if (!(instrument in INSTRUMENT_MAP)) {
      try {
        await assertTradableInstrument(instrument);
      } catch (e) {
        if (e instanceof MarketNotTradableError) return NextResponse.json({ error: e.message }, { status: e.status });
        throw e;
      }
    }
  }

  if (language != null && !isLanguage(language)) {
    return NextResponse.json(
      { error: "Invalid language. Must be one of: " + LANGUAGES.join(", ") },
      { status: 400 },
    );
  }

  // Validate the cross-market config before writing it: a saved strategy that
  // cannot be run is worse than a rejected create.
  let crossMarket: ReturnType<typeof parseCrossMarketConfig> | null = null;
  if (language === "cross_market") {
    try {
      crossMarket = parseCrossMarketConfig({ crossMarketKind, params, universe, ...(indicators?.success && { customIndicators: indicators.data }) });
    } catch (err) {
      const message =
        err instanceof CrossMarketConfigError ? err.message : String(err);
      return NextResponse.json({ error: message }, { status: 400 });
    }
  }

  if(body.builderPrompt!=null && (typeof body.builderPrompt!=="string" || !body.builderPrompt.trim() || body.builderPrompt.length>10000))return NextResponse.json({error:"Invalid builder prompt"},{status:400});
  let synced;
  if(language!=="cross_market"){
    if(pythonCode!=null && typeof pythonCode!=="string")return NextResponse.json({error:"Invalid Python source"},{status:400});
    try {synced=language==="python"?{pythonCode:pythonCode??"",...(await readPythonRules(pythonCode??"")??{nodes:[],edges:[]})}:graphSource(nodes??[],edges??[]);}
    catch{return NextResponse.json({error:"Invalid strategy rules"},{status:400});}
  }
  const strategy = await prisma.strategy.create({
    data: {
      ...(risk?.success && {accountRules:risk.data}),
      ...(indicators?.success && { customIndicators: indicators.data }),
      ...(setup?.success && { backtestSettings: JSON.parse(JSON.stringify(setup.data)) }),
      name,
      description: description ?? null,
      instrument: instrument ?? "BTC-PERP",
      // A cross-market strategy's bar size lives in its universe spec; the
      // column is kept in step so lists and labels still read correctly.
      timeframe: crossMarket ? crossMarket.universe.timeframe : (timeframe ?? "1h"),
      nodes: nodes ?? [],
      edges: edges ?? [],
      language: language ?? "graph",
      pythonCode: typeof pythonCode === "string" ? pythonCode : null,
      ...(synced ? JSON.parse(JSON.stringify(synced)) : {}),
      crossMarketKind: crossMarket ? crossMarket.kind : null,
      // Prisma's Json input type does not accept a bare Record, so the
      // validated objects are passed through a JSON round-trip.
      ...(crossMarket
        ? {
            params: JSON.parse(JSON.stringify(crossMarket.params)),
            universe: JSON.parse(JSON.stringify(crossMarket.universe)),
          }
        : {}),
    },
  });

  // The first AI message opens the strategy's first chat.
  if (body.builderPrompt) {
    const content = body.builderPrompt.trim();
    await prisma.builderConversation.create({
      data: { strategyId: strategy.id, title: chatTitle(content), turns: { create: { strategyId: strategy.id, requestKey: "creation", content } } },
    });
  }

  return NextResponse.json(strategy, { status: 201 });
}

/**
 * GET /api/strategies — list live strategies, enriched with metrics.
 *
 * `?deleted=1` returns the trash instead: strategies with `deletedAt` set,
 * most recently deleted first. Their runs and sessions were never removed,
 * so they enrich exactly like live ones.
 */
export async function GET(req: NextRequest) {
  const trash = req.nextUrl.searchParams.get("deleted") === "1";
  try {
    const [strategies, sessions, backtests] = await Promise.all([
      trash
        ? prisma.strategy.findMany({
            where: { deletedAt: { not: null } },
            orderBy: { deletedAt: "desc" },
          })
        : prisma.strategy.findMany({
            where: { deletedAt: null },
            orderBy: { createdAt: "desc" },
          }),
      prisma.paperSession.findMany({
        // Live-trading shadow sessions are internal; they are not paper results.
        where: { status: { in: ["running", "stopped"] }, mode: { not: "live-shadow" } },
        orderBy: { updatedAt: "desc" },
      }),
      // Small columns only: `log` holds full equity curves and debug events
      // (several MB per run). Lists read the stored `summary` digest instead.
      prisma.backtestRun.findMany({
        where: { status: "completed", mode: "backtest" },
        orderBy: { createdAt: "desc" },
        select: { id: true, strategyId: true, metrics: true, summary: true, createdAt: true },
      }),
    ]);

    // Only each strategy's latest run is shown. Runs saved before `summary`
    // existed get it computed from their log once and stored.
    const latest = new Map<string, (typeof backtests)[number]>();
    for (const b of backtests) if (!latest.has(b.strategyId)) latest.set(b.strategyId, b);
    const latestRuns = [...latest.values()];
    const missing = latestRuns.filter((b) => !readSummary(b.summary)).map((b) => b.id);
    if (missing.length > 0) {
      const logs = await prisma.backtestRun.findMany({ where: { id: { in: missing } }, select: { id: true, log: true } });
      await Promise.all(logs.map(async ({ id, log }) => {
        const summary = JSON.parse(JSON.stringify(summarizeBacktestLog(log)));
        const run = latestRuns.find((b) => b.id === id);
        if (run) run.summary = summary;
        await prisma.backtestRun.update({ where: { id }, data: { summary } });
      }));
    }

    const sessionIds = sessions.map((s) => s.id);
    const trades =
      sessionIds.length > 0
        ? await prisma.paperTrade.findMany({
            where: { sessionId: { in: sessionIds } },
            orderBy: { entryTime: "asc" },
            select: { sessionId: true, pnl: true, exitTime: true },
          })
        : [];

    const paperTradesBySession = new Map<string, typeof trades>();
    for (const t of trades) {
      if (!paperTradesBySession.has(t.sessionId)) {
        paperTradesBySession.set(t.sessionId, []);
      }
      paperTradesBySession.get(t.sessionId)!.push(t);
    }

    const enriched = enrichStrategies({
      strategies,
      sessions,
      backtests: latestRuns,
      paperTradesBySession,
    });
    return NextResponse.json(enriched);
  } catch (e) {
    console.error("[GET /api/strategies]", e);
    return NextResponse.json({ error: "Failed to load strategies" }, { status: 500 });
  }
}
