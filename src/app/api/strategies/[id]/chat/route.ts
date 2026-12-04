import { requestedLeverage, requestedLeverageMode } from "@/lib/ai/leverage";
import { accountRulesSchema } from "@/lib/strategy/account-rules";
import { assertTradableInstrument } from "@/lib/market-data/binance-futures";
import { backtestSettingsSchema, readBacktestSettings, runOptionsToSettings, settingsToRunOptions, describeBacktestSettings } from "@/lib/backtest/settings";
import { savedImplementation } from "@/lib/ai/saved-implementation";
import { NextRequest, NextResponse } from "next/server";
import { Prisma, type BuilderTurn } from "@prisma/client";
import { Pool } from "pg";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { POST as askBuilder } from "@/app/api/ai/builder/message/route";
import { runSavedBacktest } from "@/lib/backtest/run-saved";
import { getTimescalePool } from "@/lib/market-data/storage/timescale.client";
import {
  builderReply,
  currentDraft,
  executablePatch,
  materiallyChanges,
  matchesInstrument,
  resolveSelection,
  runOptions,
  savedSelection,
  updateDraft,
  type TurnState,
} from "@/lib/ai/builder-workflow";

type Context = { params: Promise<{ id: string }> };
const input = z.object({
  key: z.string().min(1).max(100),
  text: z.string().trim().min(1).max(10000),
  lang: z.enum(["en", "zh"]).default("en"),
  options: runOptions.default({}),
});
const json = (v: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(v));
const stateOf = (turn: BuilderTurn) => turn.state as TurnState;
const display = (t: BuilderTurn) => ({
  key: t.requestKey,
  text: t.content,
  reply: t.reply,
  error: t.error,
  done: t.done,
  saved: stateOf(t).saved,
  result: stateOf(t).result,
  suggestions: stateOf(t).suggestions,
});
const failure = (error: string, status: number) => NextResponse.json({ error }, { status });
const subrequest = (data: unknown) =>
  new NextRequest("http://localhost/internal-builder", {
    method: "POST",
    body: JSON.stringify(data),
  });
const order = [{ createdAt: "desc" as const }, { id: "desc" as const }];

// A session lock survives individual save transactions but releases on process exit.
// Keep these connections separate from the pools used to save and execute strategies.
const locks = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: 4,
  idleTimeoutMillis: 10000,
  connectionTimeoutMillis: 5000,
});
async function exclusive(id: string, fn: () => Promise<Response>) {
  const client = await locks.connect();
  let broken = false;
  try {
    const { rows } = await client.query("SELECT pg_try_advisory_lock(34829,hashtext($1)) AS held", [
      id,
    ]);
    if (!rows[0].held)
      return failure("This strategy already has a chat operation in progress.", 409);
    try {
      return await fn();
    } finally {
      await client.query("SELECT pg_advisory_unlock(34829,hashtext($1))", [id]);
    }
  } catch (e) {
    broken = true;
    throw e;
  } finally {
    client.release(broken);
  }
}

export async function GET(_req: NextRequest, { params }: Context) {
  const { id } = await params;
  const strategy = await prisma.strategy.findFirst({ where: { id, deletedAt: null } });
  if (!strategy) return failure("Strategy not found", 404);
  const turns = await prisma.builderTurn.findMany({ where: { strategyId: id }, orderBy: order });
  return NextResponse.json({
    turns: turns.reverse().map(display),
    hasImplementation: !!savedImplementation(strategy),
  });
}
export async function DELETE(_req: NextRequest, { params }: Context) {
  const { id } = await params;
  return exclusive(id, async () => {
    await prisma.builderTurn.deleteMany({ where: { strategyId: id } });
    return NextResponse.json({ turns: [] });
  });
}
export async function POST(req: NextRequest, { params }: Context) {
  const { id } = await params;
  const args = input.safeParse(await req.json().catch(() => null));
  if (!args.success) return failure("Invalid chat request", 400);
  const { key, text, lang } = args.data;
  let { options } = args.data;
  return exclusive(id, async () => {
    let strategy = await prisma.strategy.findFirst({ where: { id, deletedAt: null } });
    if (!strategy) return failure("Strategy not found", 404);
    let turn = await prisma.builderTurn.findUnique({
      where: { strategyId_requestKey: { strategyId: id, requestKey: key } },
    });
    if (turn && turn.content !== text) return failure("Message ID already in use", 409);
    if (turn?.done) return NextResponse.json({ turn: display(turn) });
    const latest = await prisma.builderTurn.findFirst({
      where: { strategyId: id },
      orderBy: order,
    });
    if (turn && latest?.id !== turn.id)
      return failure("A newer message has superseded this attempt.", 409);
    turn ??= await prisma.builderTurn.create({
      data: { strategyId: id, requestKey: key, content: text },
    });
    let state = stateOf(turn);
    try {
      if (state.saved && turn.error) {
        state.options = options;
        await prisma.builderTurn.update({
          where: { id: turn.id },
          data: { error: null, state: json(state) },
        });
      }
      if (!state.saved) {
        const history = (
          await prisma.builderTurn.findMany({
            where: { strategyId: id, id: { not: turn.id } },
            orderBy: order,
            take: 20,
          })
        ).reverse();
        const previous = [...history].reverse().find((t) => stateOf(t).revision);
        const base = currentDraft(strategy, previous && stateOf(previous));
        const pendingAccountRules=previous && stateOf(previous).revision===strategy.updatedAt.toISOString()?stateOf(previous).accountRules:undefined;
        const currentAccountRules=pendingAccountRules??strategy.accountRules??{};
        // What the workspace shows (and sends) wins over the stored copy.
        const currentSettings = backtestSettingsSchema.safeParse({ ...readBacktestSettings(strategy.backtestSettings), ...runOptionsToSettings(options) });
        const setupNow = currentSettings.success ? currentSettings.data : readBacktestSettings(strategy.backtestSettings);
        const cross = strategy.language === "cross_market";
        const implementation =
          key === "creation" && cross && strategy.crossMarketKind === "equal-weight"
            ? null
            : savedImplementation(strategy);
        const response = await askBuilder(
          subrequest({
            strategyId: id,
            lang,
            workflow: "automatic",
            mode: cross ? "cross_market" : "single",
            accountRules:currentAccountRules,
            backtestSettings: setupNow,
            savedSettings: cross ? base.selection.universe : base.selection,
            implementation,
            strategyName: strategy.name,
            strategyDescription: strategy.description,
            currentDraft: cross
              ? {
                  kind: strategy.crossMarketKind,
                  params: implementation ? undefined : strategy.params,
                  universe: base.selection.universe,
                }
              : base.draft,
            messages: [
              ...history.flatMap((t) => [
                { role: "user", content: t.content },
                ...(t.reply ? [{ role: "assistant", content: t.reply }] : []),
              ]),
              { role: "user", content: text },
            ],
          }),
        );
        const raw = await response.json();
        if (!response.ok) throw Error(raw.error ?? "Builder request failed");
        const reply = builderReply.parse(raw);
        const selection =
          reply.action === "answer"
            ? base.selection
            : resolveSelection(base.selection, reply.settingsChange, text);
        if (
          reply.action === "build" &&
          reply.draftUpdate?.timeframe &&
          reply.draftUpdate.timeframe !== selection.timeframe
        )
          throw Error(
            "The proposed rules and execution timeframe disagree. Please specify the execution timeframe.",
          );
        if (
          selection.universe?.symbols &&
          (reply.settingsChange?.hasOwnProperty("symbols") ||
            reply.settingsChange?.hasOwnProperty("exchange"))
        ) {
          const found = await getTimescalePool().query(
            "SELECT DISTINCT symbol FROM candles WHERE exchange=$1 AND symbol=ANY($2::text[])",
            [selection.universe.exchange, selection.universe.symbols],
          );
          if (found.rowCount !== selection.universe.symbols.length)
            throw Error("Some selected markets have no stored candles on this exchange.");
        }
        if (
          !cross &&
          reply.action === "build" &&
          reply.draftUpdate?.symbol &&
          !matchesInstrument(reply.draftUpdate.symbol, selection.instrument)
        )
          throw Error(
            "The proposed rules and selected execution market disagree. Please specify the market.",
          );
        // A market switch must name a listed, trading market (checked live).
        if (!cross && reply.action === "build" && selection.instrument && selection.instrument !== strategy.instrument)
          await assertTradableInstrument(selection.instrument);
        const draft =
          reply.action === "answer" ? base.draft : updateDraft(base.draft, reply, selection);
        const priorRules = accountRulesSchema.parse(currentAccountRules);
        const explicit = reply.action === "build" ? requestedLeverage(text) : undefined;
        const mode = reply.action === "build" ? requestedLeverageMode(text) : undefined;
        if (mode === "auto" && cross) throw Error("逐单自动杠杆适用于固定数量订单。跨市场策略按组合权重下单。");
        const modeChanged = mode != null && mode !== (priorRules.leverageMode ?? "fixed");
        const leverage = explicit ?? (modeChanged ? 1 : priorRules.leverage);
        const proposed = reply.accountRules;
        if (proposed?.leverageMode && proposed.leverageMode !== (mode ?? priorRules.leverageMode ?? "fixed"))
          throw Error("请明确指定杠杆模式，例如「启用逐单自动配杠杆，最高杠杆 5 倍」。");
        if (proposed?.leverage != null && proposed.leverage !== (leverage ?? 1))
          throw Error("请明确指定倍数，例如「最高杠杆 5 倍」。To change leverage, specify the multiplier.");
        const accountRules = reply.action === "answer" ? pendingAccountRules :
          explicit != null || mode || proposed ? {
            ...(explicit != null || mode ? priorRules : {}), ...proposed,
            leverage, leverageMode: mode ?? priorRules.leverageMode,
          } : pendingAccountRules;
        if(!implementation && !cross && !draft.riskRules?.stopLoss && accountRules && (accountRules.entryRiskPct || accountRules.maxDrawdownPct || accountRules.conditions?.some(c=>c.effect!=="allowEntry")))draft.riskRules={...draft.riskRules,stopLoss:{type:"account_policy"}};
        // Setup patch from the builder: merged, validated (an invalid value fails
        // the turn with the reason rather than being dropped) and saved.
        let nextSetup: typeof setupNow | undefined;
        if (reply.action === "build" && reply.backtestSettings && Object.keys(reply.backtestSettings).length) {
          const merged = backtestSettingsSchema.safeParse({ ...setupNow, ...reply.backtestSettings });
          if (!merged.success) throw Error("The proposed backtest setup is invalid: " + merged.error.issues.map((i) => i.message).join("; "));
          nextSetup = merged.data;
          options = { ...options, ...settingsToRunOptions(nextSetup) };
          if (!describeBacktestSettings(nextSetup)) nextSetup = undefined;
        }
        state = {
          accountRules,selection,
          draft,
          options,
          suggestions: reply.action === "clarify" ? reply.quickReplies : undefined,
          revision: strategy.updatedAt.toISOString(),
        };
        turn = await prisma.builderTurn.update({
          where: { id: turn.id },
          data: { reply: reply.message, error: null, state: json(state) },
        });
        const executable=await executablePatch(strategy, draft, selection, reply, !!implementation);
        const rulesPatch=accountRules && reply.action==="build" && (implementation || executable) ? {...executable,accountRules}:executable;
        const patch=nextSetup ? {...(rulesPatch ?? {}), backtestSettings: nextSetup} : rulesPatch;
        if (!patch || !materiallyChanges(strategy, patch)) {
          turn = await prisma.builderTurn.update({ where: { id: turn.id }, data: { done: true } });
          return NextResponse.json({ turn: display(turn) });
        }
        const expected = strategy.updatedAt;
        const turnId = turn.id;
        strategy = await prisma.$transaction(async (tx) => {
          const write = await tx.strategy.updateMany({
            where: {
              id,
              updatedAt: expected,
              deletedAt: null,
              paperSessions: { none: { status: "running" } },
            },
            data: JSON.parse(JSON.stringify(patch)),
          });
          if (write.count !== 1)
            throw Error(
              "Strategy changed or paper trading is active. Review the current settings before retrying.",
            );
          const saved = await tx.strategy.findUniqueOrThrow({ where: { id } });
          if (reply.sourceEdits || (implementation && reply.action === "build")) delete state.draft;
          state.saved = state.revision = saved.updatedAt.toISOString();
          await tx.builderTurn.update({ where: { id: turnId }, data: { state: json(state) } });
          return saved;
        });
      }
      let run = await prisma.backtestRun.findUnique({ where: { id: turn.id } });
      if (run?.status !== "completed") {
        if (strategy.updatedAt.toISOString() !== state.saved)
          throw Error("This version has been superseded. Run the current strategy instead.");
        const response = await runSavedBacktest(subrequest(state.options ?? {}), strategy, turn.id);
        if (!response.ok) {
          const data = await response.json();
          throw Error(data.error ?? "Backtest failed");
        }
        run = await prisma.backtestRun.findUniqueOrThrow({ where: { id: turn.id } });
      }
      const selected = state.selection ?? savedSelection(strategy);
      state.result = {
        id: run.id,
        market: selected.universe
          ? [selected.universe.exchange, ...(selected.universe.symbols ?? ["*"])].join(" · ")
          : selected.instrument,
        timeframe: selected.timeframe,
        startTime: run.startTime,
        endTime: run.endTime,
      };
      turn = await prisma.builderTurn.update({
        where: { id: turn.id },
        data: { done: true, error: null, state: json(state) },
      });
    } catch (e) {
      turn = await prisma.builderTurn.update({
        where: { id: turn.id },
        data: { error: e instanceof Error ? e.message : "Builder failed" },
      });
    }
    return NextResponse.json({ turn: display(turn) });
  });
}
