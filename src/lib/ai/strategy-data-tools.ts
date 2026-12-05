/**
 * Read-only tools the strategy AI can call to look at this strategy's
 * backtest results and paper trading, so it can answer questions such as
 * "why did it lose in March?" from the data rather than guess.
 *
 * Every result is a bounded summary: a run's log can be several MB (one
 * equity point per bar), so tools return metrics, monthly tables, filtered
 * and capped trade lists and downsampled curves, and say when they cut
 * something. Results are data, never instructions.
 */
import { windowShortfall } from "@/lib/backtest/window-shortfall";
import type Anthropic from "@anthropic-ai/sdk";
import { prisma } from "@/lib/prisma";
import { isTradeDetails } from "@/lib/backtest/trade-details";

/** Hard cap on one tool result, in characters of JSON. */
const MAX_RESULT_CHARS = 24_000;
const MAX_TRADES = 60;
const MAX_CURVE_POINTS = 120;

const dateField = { type: "string", description: "ISO date or date-time (UTC), e.g. 2026-03-01" };
const runField = { type: "string", description: "Backtest run id from list_backtests. Omit for the latest completed run." };

export const STRATEGY_DATA_TOOLS: Anthropic.Tool[] = [
  {
    name: "list_backtests",
    description: "List this strategy's recent backtest runs (newest first) with period, status and headline metrics.",
    input_schema: { type: "object", properties: {} },
  },
  {
    name: "get_backtest_overview",
    description: "Metrics of one backtest run: totals, in-sample vs out-of-sample split, costs, and a month-by-month table of return, trades and P&L. Start here for questions about results.",
    input_schema: { type: "object", properties: { runId: runField } },
  },
  {
    name: "get_backtest_trades",
    description: `Trades of one backtest run with entry/exit times and prices, P&L, fees, exit reason, the rule that fired and staged-exit fills. Filter by period and side; sort by time or P&L. At most ${MAX_TRADES} trades per call; the total count is always returned.`,
    input_schema: {
      type: "object",
      properties: {
        runId: runField, from: dateField, to: dateField,
        side: { type: "string", enum: ["long", "short"] },
        sort: { type: "string", enum: ["time", "worst", "best"], description: "Default time." },
        limit: { type: "integer", minimum: 1, maximum: MAX_TRADES },
      },
    },
  },
  {
    name: "get_equity_curve",
    description: `Equity and drawdown of one backtest run over a period, downsampled to at most ${MAX_CURVE_POINTS} points.`,
    input_schema: { type: "object", properties: { runId: runField, from: dateField, to: dateField } },
  },
  {
    name: "get_paper_trading",
    description: "This strategy's paper-trading session (the running one, else the latest): status, market, equity, open position, P&L and its trades (filterable by period, newest first, capped).",
    input_schema: { type: "object", properties: { from: dateField, to: dateField, limit: { type: "integer", minimum: 1, maximum: MAX_TRADES } } },
  },
];

export const STRATEGY_DATA_TOOL_NAMES = new Set(STRATEGY_DATA_TOOLS.map((t) => t.name));

type Input = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const round = (v: unknown, d = 4) => { const n = num(v); return n == null ? null : Math.round(n * 10 ** d) / 10 ** d; };
const ms = (v: unknown) => { const s = str(v); if (!s) return undefined; const t = Date.parse(s); return Number.isFinite(t) ? t : undefined; };
/** A "to" date without a time means the whole day. */
const endMs = (v: unknown) => { const t = ms(v); return t != null && /^\d{4}-\d{2}-\d{2}$/.test(String(v).trim()) ? t + 86_400_000 - 1 : t; };

/** Run a tool and return its JSON result (capped). Errors come back as `{ error }`. */
export async function runStrategyDataTool(strategyId: string, name: string, input: Input): Promise<string> {
  let result: unknown;
  try {
    result = await dispatch(strategyId, name, input ?? {});
  } catch (e) {
    result = { error: e instanceof Error ? e.message : String(e) };
  }
  return capJson(result);
}

function capJson(value: unknown): string {
  const text = JSON.stringify(value);
  if (text.length <= MAX_RESULT_CHARS) return text;
  return JSON.stringify({ truncated: true, note: "Result too large; narrow the period or lower the limit.", partial: text.slice(0, MAX_RESULT_CHARS - 200) });
}

async function dispatch(strategyId: string, name: string, input: Input): Promise<unknown> {
  switch (name) {
    case "list_backtests": return listBacktests(strategyId);
    case "get_backtest_overview": return backtestOverview(await findRun(strategyId, input.runId));
    case "get_backtest_trades": return backtestTrades(await findRun(strategyId, input.runId, false), input);
    case "get_equity_curve": return equityCurve(await findRun(strategyId, input.runId), input);
    case "get_paper_trading": return paperTrading(strategyId, input);
    default: return { error: `Unknown tool ${name}` };
  }
}

async function listBacktests(strategyId: string) {
  const runs = await prisma.backtestRun.findMany({
    where: { strategyId, mode: "backtest" }, orderBy: { createdAt: "desc" }, take: 10,
    select: { id: true, status: true, createdAt: true, startTime: true, endTime: true, metrics: true },
  });
  return {
    runs: runs.map((r) => {
      const m = (r.metrics ?? {}) as Record<string, unknown>;
      return { id: r.id, status: r.status, ranAt: r.createdAt, from: r.startTime, to: r.endTime, totalReturnPct: round(m.totalReturnPct, 2), sharpe: round(m.sharpe, 2), maxDrawdownPct: round(m.maxDrawdownPct, 2), trades: num(m.numberOfTrades) ?? null };
    }),
  };
}

type RunRow = { id: string; startTime: string | null; endTime: string | null; createdAt: Date; metrics: unknown; log: unknown };

async function findRun(strategyId: string, runId: unknown, withLog = true): Promise<RunRow> {
  const id = str(runId);
  const run = await prisma.backtestRun.findFirst({
    where: { strategyId, mode: "backtest", status: "completed", ...(id && { id }) },
    orderBy: { createdAt: "desc" },
    select: { id: true, startTime: true, endTime: true, createdAt: true, metrics: true, log: withLog },
  });
  if (!run) throw Error(id ? `No completed backtest ${id} for this strategy.` : "This strategy has no completed backtest yet.");
  return { ...run, log: withLog ? run.log : null };
}

type Curve = Array<{ time: string; equity: number }>;
const curveOf = (log: unknown): Curve => {
  const c = (log as { equityCurve?: unknown } | null)?.equityCurve;
  return Array.isArray(c) ? c.filter((p): p is { time: string; equity: number } => typeof p?.time === "string" && typeof p?.equity === "number") : [];
};

async function backtestOverview(run: RunRow) {
  const log = (run.log ?? {}) as Record<string, unknown>;
  const curve = curveOf(log);
  const trades = await prisma.trade.findMany({ where: { runId: run.id }, select: { entryTime: true, exitTime: true, pnl: true } });
  // Month by month: return from the previous month-end equity, plus trades closed in the month.
  const months = new Map<string, { first: number; last: number; trades: number; pnl: number; wins: number }>();
  let prevEnd = num(log.initialCapital) ?? curve[0]?.equity;
  for (const p of curve) {
    const k = p.time.slice(0, 7);
    const m = months.get(k);
    if (m) m.last = p.equity; else months.set(k, { first: prevEnd ?? p.equity, last: p.equity, trades: 0, pnl: 0, wins: 0 });
    prevEnd = p.equity;
  }
  for (const t of trades) {
    const k = (t.exitTime ?? t.entryTime).slice(0, 7);
    const m = months.get(k) ?? { first: 0, last: 0, trades: 0, pnl: 0, wins: 0 };
    m.trades++; m.pnl += t.pnl; if (t.pnl > 0) m.wins++;
    months.set(k, m);
  }
  const split = log.split as { trainFraction?: number; splitTime?: string; train?: { metrics?: unknown; tradeCount?: number }; test?: { metrics?: unknown; tradeCount?: number } } | null | undefined;
  return {
    runId: run.id, ranAt: run.createdAt, from: run.startTime, to: run.endTime,
    // Present when the data covered less than the dates that were asked for.
    requestedWindowNotCovered: typeof log.timeframe === "string" ? windowShortfall(run, log.timeframe) : null,
    instrument: log.instrument ?? null, timeframe: log.timeframe ?? null,
    initialCapital: num(log.initialCapital) ?? null, feeBps: num(log.feeBps) ?? null, slippageBps: num(log.slippageBps) ?? null,
    accountRules: log.accountRules ?? null,
    metrics: run.metrics,
    split: split ? { trainFraction: split.trainFraction, splitTime: split.splitTime, inSample: split.train?.metrics ?? null, outOfSample: split.test?.metrics ?? null } : (log.splitUnavailable ?? null),
    months: [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, m]) => ({
      month, returnPct: m.first ? round(((m.last - m.first) / m.first) * 100, 2) : null, endEquity: round(m.last, 2), tradesClosed: m.trades, pnl: round(m.pnl, 2), wins: m.wins,
    })),
    dataQuality: log.dataQuality ?? null,
  };
}

async function backtestTrades(run: RunRow, input: Input) {
  const from = ms(input.from), to = endMs(input.to);
  const side = input.side === "long" || input.side === "short" ? input.side : undefined;
  const limit = Math.min(Math.max(1, Math.floor(num(input.limit) ?? 30)), MAX_TRADES);
  const all = await prisma.trade.findMany({
    where: { runId: run.id, ...(side && { side }) }, orderBy: { entryTime: "asc" },
    select: { side: true, entryTime: true, entryPrice: true, exitTime: true, exitPrice: true, qty: true, pnl: true, details: true },
  });
  const inRange = all.filter((t) => {
    const at = Date.parse(t.exitTime ?? t.entryTime);
    return (from == null || at >= from) && (to == null || Date.parse(t.entryTime) <= to);
  });
  const sorted = input.sort === "worst" ? [...inRange].sort((a, b) => a.pnl - b.pnl) : input.sort === "best" ? [...inRange].sort((a, b) => b.pnl - a.pnl) : inRange;
  const shown = sorted.slice(0, limit);
  const total = inRange.reduce((s, t) => s + t.pnl, 0);
  return {
    runId: run.id, matching: inRange.length, shown: shown.length,
    totals: { pnl: round(total, 2), wins: inRange.filter((t) => t.pnl > 0).length, losses: inRange.filter((t) => t.pnl < 0).length },
    trades: shown.map((t) => {
      const d = isTradeDetails(t.details) ? t.details : null;
      return {
        side: t.side, entryTime: t.entryTime, entryPrice: round(t.entryPrice, 6), exitTime: t.exitTime, exitPrice: round(t.exitPrice, 6), qty: round(t.qty, 6), pnl: round(t.pnl, 2),
        ...(d && {
          exitReason: d.exit.kind, entryRule: d.entry.rule ?? null, exitRule: d.exit.rule ?? null, fees: round(d.fees, 2), leverage: d.leverage ?? null,
          stop: d.slPrice ?? null, target: d.tpPrice ?? null,
          ...(d.fills?.length && { fills: d.fills.map((f) => ({ time: f.time, price: round(f.price, 6), qty: round(f.qty, 6), pnl: round(f.pnl, 2), kind: f.kind })) }),
        }),
      };
    }),
  };
}

function downsample<T>(arr: T[], max: number): T[] {
  if (arr.length <= max) return arr;
  const step = (arr.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => arr[Math.round(i * step)]);
}

function equityCurve(run: RunRow, input: Input) {
  const from = ms(input.from), to = endMs(input.to);
  const curve = curveOf(run.log);
  let peak = -Infinity;
  const withDd = curve.map((p) => { peak = Math.max(peak, p.equity); return { time: p.time, equity: p.equity, drawdownPct: peak > 0 ? ((p.equity - peak) / peak) * 100 : 0 }; });
  const slice = withDd.filter((p) => { const t = Date.parse(p.time); return (from == null || t >= from) && (to == null || t <= to); });
  const worst = slice.reduce<{ time: string; drawdownPct: number } | null>((w, p) => (!w || p.drawdownPct < w.drawdownPct ? p : w), null);
  return {
    runId: run.id, points: slice.length,
    start: slice[0] ? round(slice[0].equity, 2) : null, end: slice.at(-1) ? round(slice.at(-1)!.equity, 2) : null,
    worstDrawdown: worst ? { time: worst.time, drawdownPct: round(worst.drawdownPct, 2) } : null,
    curve: downsample(slice, MAX_CURVE_POINTS).map((p) => ({ time: p.time, equity: round(p.equity, 2), drawdownPct: round(p.drawdownPct, 2) })),
  };
}

async function paperTrading(strategyId: string, input: Input) {
  const session = await prisma.paperSession.findFirst({
    where: { strategyId, mode: { not: "live-shadow" } },
    orderBy: { updatedAt: "desc" },
  });
  const running = await prisma.paperSession.findFirst({ where: { strategyId, status: "running", mode: { not: "live-shadow" } }, orderBy: { updatedAt: "desc" } });
  const s = running ?? session;
  if (!s) return { error: "This strategy has no paper-trading session." };
  const from = ms(input.from), to = endMs(input.to);
  const limit = Math.min(Math.max(1, Math.floor(num(input.limit) ?? 30)), MAX_TRADES);
  const where = { sessionId: s.id, ...((from != null || to != null) && { entryTime: { ...(from != null && { gte: new Date(from) }), ...(to != null && { lte: new Date(to) }) } }) };
  const [trades, count, agg, wins] = await Promise.all([
    prisma.paperTrade.findMany({ where, orderBy: { entryTime: "desc" }, take: limit }),
    prisma.paperTrade.count({ where }),
    prisma.paperTrade.aggregate({ where, _sum: { pnl: true } }),
    prisma.paperTrade.count({ where: { ...where, pnl: { gt: 0 } } }),
  ]);
  return {
    sessionId: s.id, status: s.status, instrument: s.instrument, timeframe: s.timeframe, startedAt: s.startedAt, lastUpdate: s.updatedAt,
    replay: s.replaySpeed != null ? { barsPerSecond: s.replaySpeed, until: s.replayUntil, cursor: s.barCursor } : null,
    equity: round(s.equity, 2), realizedPnl: round(s.realizedPnl, 2), unrealizedPnl: round(s.unrealizedPnl, 2), lastPrice: round(s.lastPrice, 6),
    position: s.positionSide ? { side: s.positionSide, qty: s.positionQty, entryPrice: s.positionEntryPrice, openedAt: s.positionOpenedAt } : null,
    trades: { matching: count, shown: trades.length, pnl: round(agg._sum.pnl ?? 0, 2), wins,
      list: trades.map((t) => ({ side: t.side, entryTime: t.entryTime, entryPrice: round(t.entryPrice, 6), exitTime: t.exitTime, exitPrice: round(t.exitPrice, 6), qty: round(t.qty, 6), pnl: round(t.pnl, 2), ...(Array.isArray(t.fills) && t.fills.length && { fills: t.fills }) })) },
  };
}

/** A few lines on what data exists, added to the AI's context so it knows when to call the tools. */
export async function strategyDataBrief(strategyId: string): Promise<string> {
  const [latest, count, paper] = await Promise.all([
    prisma.backtestRun.findFirst({ where: { strategyId, mode: "backtest", status: "completed" }, orderBy: { createdAt: "desc" }, select: { id: true, startTime: true, endTime: true, metrics: true } }),
    prisma.backtestRun.count({ where: { strategyId, mode: "backtest" } }),
    prisma.paperSession.findFirst({ where: { strategyId, mode: { not: "live-shadow" } }, orderBy: { updatedAt: "desc" }, select: { status: true, instrument: true, timeframe: true, equity: true, _count: { select: { trades: true } } } }),
  ]);
  const m = (latest?.metrics ?? {}) as Record<string, unknown>;
  const bt = latest
    ? `Latest completed backtest ${latest.id}: ${latest.startTime?.slice(0, 10)} → ${latest.endTime?.slice(0, 10)}, return ${round(m.totalReturnPct, 2)}%, Sharpe ${round(m.sharpe, 2)}, max drawdown ${round(m.maxDrawdownPct, 2)}%, ${num(m.numberOfTrades) ?? "?"} trades (${count} runs in total).`
    : "No completed backtest yet.";
  const pp = paper ? `Paper trading: ${paper.status} on ${paper.instrument} ${paper.timeframe}, equity ${round(paper.equity, 2)}, ${paper._count.trades} trades.` : "No paper trading yet.";
  return `${bt} ${pp}`;
}
