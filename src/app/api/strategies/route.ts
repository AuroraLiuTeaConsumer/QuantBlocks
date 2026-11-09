import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { isTimeframe, TIMEFRAMES, INSTRUMENT_MAP } from "@/lib/market-data/types";
import { enrichStrategies } from "@/lib/portfolio/enrich";


const LANGUAGES = ["graph", "python"] as const;
type StrategyLanguage = (typeof LANGUAGES)[number];
function isLanguage(v: unknown): v is StrategyLanguage {
  return typeof v === "string" && (LANGUAGES as readonly string[]).includes(v);
}

// POST /api/strategies — create a new strategy
export async function POST(req: NextRequest) {
  const body = await req.json();
  const { name, description, timeframe, nodes, edges, instrument, language, pythonCode } =
    body;

  if (!name) {
    return NextResponse.json({ error: "name is required" }, { status: 400 });
  }

  if (timeframe != null && !isTimeframe(timeframe)) {
    return NextResponse.json(
      { error: "Invalid timeframe. Must be one of: " + TIMEFRAMES.join(", ") },
      { status: 400 },
    );
  }

  if (instrument != null && !(instrument in INSTRUMENT_MAP)) {
    return NextResponse.json(
      {
        error: "Invalid instrument. Must be one of: " + Object.keys(INSTRUMENT_MAP).join(", "),
      },
      { status: 400 },
    );
  }

  if (language != null && !isLanguage(language)) {
    return NextResponse.json(
      { error: "Invalid language. Must be one of: " + LANGUAGES.join(", ") },
      { status: 400 },
    );
  }

  const strategy = await prisma.strategy.create({
    data: {
      name,
      description: description ?? null,
      instrument: instrument ?? "BTC-PERP",
      timeframe: timeframe ?? "1h",
      nodes,
      edges,
      language: language ?? "graph",
      pythonCode: typeof pythonCode === "string" ? pythonCode : null,
    },
  });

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
        where: { status: { in: ["running", "stopped"] } },
        orderBy: { updatedAt: "desc" },
      }),
      prisma.backtestRun.findMany({
        where: { status: "completed", mode: "backtest" },
        orderBy: { createdAt: "desc" },
      }),
    ]);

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
      backtests,
      paperTradesBySession,
    });
    return NextResponse.json(enriched);
  } catch (e) {
    console.error("[GET /api/strategies]", e);
    return NextResponse.json({ error: "Failed to load strategies" }, { status: 500 });
  }
}
