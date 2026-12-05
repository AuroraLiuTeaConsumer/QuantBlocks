import { mentionsLeverage, requestedLeverage, requestedLeverageMode } from "@/lib/ai/leverage";
import { accountRulesSchema } from "@/lib/strategy/account-rules";
import { assertTradableInstrument } from "@/lib/market-data/binance-futures";
import { backtestSettingsSchema, readBacktestSettings, runOptionsToSettings, settingsToRunOptions, describeBacktestSettings } from "@/lib/backtest/settings";
import { savedImplementation } from "@/lib/ai/saved-implementation";
import { NextRequest, NextResponse } from "next/server";
import { Prisma, type BuilderTurn } from "@prisma/client";
import { Pool } from "pg";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { chatTitle } from "@/lib/ai/chat-title";
import { chatImageSchema, chatMessages, MAX_CHAT_IMAGES, storedImages } from "@/lib/ai/chat-images";
import { POST as askBuilder } from "@/app/api/ai/builder/message/route";
import { runSavedBacktest } from "@/lib/backtest/run-saved";
import { windowShortfall } from "@/lib/backtest/window-shortfall";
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
  /** Omitted: a new chat starts with this message. */
  conversationId: z.string().min(1).max(100).optional(),
  images: z.array(chatImageSchema).max(MAX_CHAT_IMAGES).default([]),
});
const json = (v: unknown): Prisma.InputJsonValue => JSON.parse(JSON.stringify(v));
const stateOf = (turn: BuilderTurn) => turn.state as TurnState;
const display = (t: BuilderTurn) => ({
  key: t.requestKey,
  images: storedImages(t.attachments).map((img) => img.mediaType),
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

/**
 * GET ?conversation=ID — the strategy's chats and one chat's turns (the most
 * recently active one when no id is given).
 */
export async function GET(req: NextRequest, { params }: Context) {
  const { id } = await params;
  const strategy = await prisma.strategy.findFirst({ where: { id, deletedAt: null } });
  if (!strategy) return failure("Strategy not found", 404);
  const conversations = await prisma.builderConversation.findMany({
    where: { strategyId: id },
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    select: { id: true, title: true, updatedAt: true, _count: { select: { turns: true } } },
  });
  const wanted = req.nextUrl.searchParams.get("conversation");
  const current = (wanted && conversations.find((c) => c.id === wanted)) || (wanted === "new" ? null : conversations[0]) || null;
  const turns = current ? await prisma.builderTurn.findMany({ where: { conversationId: current.id }, orderBy: order }) : [];
  return NextResponse.json({
    conversations: conversations.map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, turns: c._count.turns })),
    conversationId: current?.id ?? null,
    turns: turns.reverse().map(display),
    hasImplementation: !!savedImplementation(strategy),
  });
}

/** DELETE ?conversation=ID — delete one chat and its messages. The strategy is unchanged. */
export async function DELETE(req: NextRequest, { params }: Context) {
  const { id } = await params;
  const conversationId = req.nextUrl.searchParams.get("conversation");
  if (!conversationId) return failure("Choose a chat to delete", 400);
  return exclusive(`${id}:${conversationId}`, async () => {
    const gone = await prisma.builderConversation.deleteMany({ where: { id: conversationId, strategyId: id } });
    if (!gone.count) return failure("Chat not found", 404);
    return NextResponse.json({ deleted: conversationId });
  });
}

/** PATCH { conversationId, title } — rename a chat. */
export async function PATCH(req: NextRequest, { params }: Context) {
  const { id } = await params;
  const body = z.object({ conversationId: z.string().min(1), title: z.string().trim().min(1).max(80) }).safeParse(await req.json().catch(() => null));
  if (!body.success) return failure("Enter a chat name of 1–80 characters.", 400);
  const done = await prisma.builderConversation.updateMany({ where: { id: body.data.conversationId, strategyId: id }, data: { title: body.data.title } });
  if (!done.count) return failure("Chat not found", 404);
  return NextResponse.json({ id: body.data.conversationId, title: body.data.title });
}
export async function POST(req: NextRequest, { params }: Context) {
  const { id } = await params;
  const args = input.safeParse(await req.json().catch(() => null));
  if (!args.success) return failure("Invalid chat request", 400);
  const { key, text, lang, images } = args.data;
  let { options } = args.data;
  if (!(await prisma.strategy.findFirst({ where: { id, deletedAt: null }, select: { id: true } }))) return failure("Strategy not found", 404);
  // A retried message stays in its chat; a new one goes to the chosen chat or starts one.
  const existing = await prisma.builderTurn.findUnique({ where: { strategyId_requestKey: { strategyId: id, requestKey: key } }, select: { conversationId: true } });
  let conversationId = existing?.conversationId ?? args.data.conversationId;
  if (conversationId && !existing && !(await prisma.builderConversation.findFirst({ where: { id: conversationId, strategyId: id }, select: { id: true } })))
    return failure("Chat not found", 404);
  conversationId ??= (await prisma.builderConversation.create({ data: { strategyId: id, title: chatTitle(text) }, select: { id: true } })).id;
  const chatId = conversationId;
  // One message at a time per chat. Other chats can run alongside; saving the
  // strategy is still guarded by its revision (see the transaction below).
  return exclusive(`${id}:${chatId}`, async () => {
    let strategy = await prisma.strategy.findFirst({ where: { id, deletedAt: null } });
    if (!strategy) return failure("Strategy not found", 404);
    let turn = await prisma.builderTurn.findUnique({
      where: { strategyId_requestKey: { strategyId: id, requestKey: key } },
    });
    if (turn && turn.content !== text) return failure("Message ID already in use", 409);
    if (turn?.done) return NextResponse.json({ turn: display(turn), conversationId: chatId });
    const latest = await prisma.builderTurn.findFirst({
      where: { conversationId: chatId },
      orderBy: order,
    });
    if (turn && latest?.id !== turn.id)
      return failure("A newer message has superseded this attempt.", 409);
    turn ??= await prisma.builderTurn.create({
      data: { strategyId: id, conversationId: chatId, requestKey: key, content: text, ...(images.length && { attachments: json(images) }) },
    });
    await prisma.builderConversation.update({ where: { id: chatId }, data: { updatedAt: new Date() } });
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
            where: { conversationId: chatId, id: { not: turn.id } },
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
            messages: chatMessages(history, { content: text, attachments: turn.attachments }),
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
        const proposed = reply.accountRules;
        // The user's own words set leverage. The AI's reading counts for a bare
        // "use 5x", and it may lower leverage when asked ("reduce the leverage"),
        // never raise it on its own.
        const stated = reply.action === "build" ? requestedLeverage(text, proposed?.leverage) : undefined;
        const lowered = stated == null && reply.action === "build" && proposed?.leverage != null
          && proposed.leverage < (priorRules.leverage ?? 1) && mentionsLeverage(text) ? proposed.leverage : undefined;
        const explicit = stated ?? lowered;
        const mode = reply.action === "build" ? requestedLeverageMode(text) : undefined;
        if (mode === "auto" && cross) throw Error("逐单自动杠杆适用于固定数量订单。跨市场策略按组合权重下单。");
        const modeChanged = mode != null && mode !== (priorRules.leverageMode ?? "fixed");
        const leverage = explicit ?? (modeChanged ? 1 : priorRules.leverage);
        if (proposed?.leverageMode && proposed.leverageMode !== (mode ?? priorRules.leverageMode ?? "fixed"))
          throw Error("请明确指定杠杆模式，例如「启用逐单自动配杠杆，最高杠杆 5 倍」。");
        if (proposed?.leverage != null && proposed.leverage !== (leverage ?? 1))
          throw Error(`To change leverage, say the multiplier you want, e.g. "use ${proposed.leverage}x leverage". 要修改杠杆，请说明倍数，例如「杠杆改成 ${proposed.leverage} 倍」。`);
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
          data: { reply: reply.action === "build" ? withLeverageNote(reply.message, priorRules, accountRules) : reply.message, error: null, state: json(state) },
        });
        const executable=await executablePatch(strategy, draft, selection, reply, !!implementation);
        const rulesPatch=accountRules && reply.action==="build" && (implementation || executable) ? {...executable,accountRules}:executable;
        const patch=nextSetup ? {...(rulesPatch ?? {}), backtestSettings: nextSetup} : rulesPatch;
        if (!patch || !materiallyChanges(strategy, patch)) {
          turn = await prisma.builderTurn.update({ where: { id: turn.id }, data: { done: true } });
          return NextResponse.json({ turn: display(turn), conversationId: chatId });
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
        ...windowShortfall(run, selected.timeframe),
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
    return NextResponse.json({ turn: display(turn), conversationId: chatId });
  });
}

/** A one-line confirmation when the turn changes leverage, so the change is never silent. */
function withLeverageNote(message: string, before: { leverage?: number; leverageMode?: string }, after: { leverage?: number; leverageMode?: string } | null | undefined): string {
  if (!after) return message;
  const from = before.leverage ?? 1, to = after.leverage ?? 1;
  const modeFrom = before.leverageMode ?? "fixed", modeTo = after.leverageMode ?? modeFrom;
  const notes: string[] = [];
  if (to !== from) notes.push(`Leverage: ${from}x → ${to}x.`);
  if (modeTo !== modeFrom) notes.push(`Leverage mode: ${modeFrom} → ${modeTo}.`);
  return notes.length ? `${message}\n\n${notes.join(" ")}` : message;
}
