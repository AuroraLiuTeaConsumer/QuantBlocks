import { builderModel } from "@/lib/ai/builder-model";
import { INSTRUMENT_MAP } from "@/lib/market-data/types";
import { indicatorInstructions, missingSchema, provisionIndicators } from "@/lib/ai/provision-indicators";
import { indicatorRegistry } from "@/lib/indicators/registry";
import { aiCustomIndicators } from "@/lib/ai/custom-indicators";
import { CROSS_MARKET_BUILDER_PROMPT } from "@/lib/ai/cross-market-prompt";
import { customPortfolioSchema } from "@/lib/strategy/cross-market/custom";
import { NextRequest, NextResponse } from "next/server";
import Anthropic from "@anthropic-ai/sdk";
import { BUILDER_SYSTEM_PROMPT } from "@/lib/ai/builder-prompt";
import { parseLLMJsonObject } from "@/lib/ai/parse-llm-json";
import { EMPTY_DRAFT } from "@/lib/ai/ai-builder-state";
import type {
  BuilderMessageRequest,
  BuilderMessageResponse,
  AIBuilderMessage,
} from "@/types/ai-builder";

// The final turn must emit a full strategy summary (prose `message`) PLUS a
// complete `draftUpdate` (entry/exit/risk conditions) in a single JSON object.
// 1024 tokens truncated that payload mid-JSON, which made the parser fail and
// surfaced as "Model returned non-JSON output." Give the draft room to breathe.
const MAX_TOKENS = 4096;

/**
 * POST /api/ai/builder/message
 *
 * Stateless conversational endpoint for the AI Strategy Builder.
 * Receives the full conversation history + current draft on every call,
 * returns the next assistant message + a partial draft update.
 *
 * Input:  { messages: AIBuilderMessage[], currentDraft: StrategyDraft, canvasContext?: unknown }
 * Output: BuilderMessageResponse
 */
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const { messages, currentDraft, canvasContext } = body as Partial<BuilderMessageRequest>;

  const crossMarket = body.mode === "cross_market";
  const MAX_MESSAGES = 50;
  const MAX_CONTENT_LENGTH = 10_000;

  if (!Array.isArray(messages) || messages.length === 0) {
    return NextResponse.json(
      { error: "messages (non-empty array) is required" },
      { status: 400 }
    );
  }
  if (messages.length > MAX_MESSAGES) {
    return NextResponse.json(
      { error: `Conversation too long (max ${MAX_MESSAGES} messages)` },
      { status: 400 }
    );
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "ANTHROPIC_API_KEY is not configured on the server" },
      { status: 503 }
    );
  }

  const client = new Anthropic({ apiKey });

  // Build the Anthropic messages array from the conversation history.
  // The welcome message is never included in the messages sent from the client,
  // so the first message here is always role: "user". ✓
  // Validate role strictly to prevent injecting a system role into the Anthropic API.
  const claudeMessages: { role: "user" | "assistant"; content: string }[] = [];
  for (const m of messages as Array<unknown>) {
    const msg = m as Partial<AIBuilderMessage>;
    if (msg.role !== "user" && msg.role !== "assistant") {
      return NextResponse.json({ error: "Invalid message role" }, { status: 400 });
    }
    if (typeof msg.content !== "string") {
      return NextResponse.json({ error: "Message content must be a string" }, { status: 400 });
    }
    claudeMessages.push({ role: msg.role, content: msg.content.slice(0, MAX_CONTENT_LENGTH) });
  }

  // Inject current draft + optional canvas summary as a second system block.
  // The canvas summary is compact (node type counts, not full positions) to save tokens.
  let draftContext = `Current strategy draft:\n${JSON.stringify(currentDraft ?? EMPTY_DRAFT, null, 2)}`;
  if (canvasContext && typeof canvasContext === "object") {
    const ctx = canvasContext as { nodes?: unknown[]; edges?: unknown[] };
    if (Array.isArray(ctx.nodes) && ctx.nodes.length > 0) {
      // Whitelist against known node types so user-controlled strings can't
      // inject arbitrary text into the system prompt via a crafted graph.
      const KNOWN_NODE_TYPES = new Set([
        "rsi", "indicator", "price", "volume", "compare", "cross",
        "and", "or", "not", "open_position", "close_position", "set_risk",
      ]);
      const typeCounts: Record<string, number> = {};
      for (const n of ctx.nodes as Array<{ type?: string }>) {
        const t = (typeof n.type === "string" && KNOWN_NODE_TYPES.has(n.type)) ? n.type : "unknown";
        typeCounts[t] = (typeCounts[t] ?? 0) + 1;
      }
      const summary = Object.entries(typeCounts)
        .map(([t, c]) => `${c}× ${t}`)
        .join(", ");
      draftContext += `\n\nExisting canvas (${ctx.nodes.length} nodes): ${summary}.`;
    }
  }

  let catalog: Awaited<ReturnType<typeof aiCustomIndicators>> = [];
  try {
      catalog = await aiCustomIndicators(body.strategyId);
      if (catalog.length) draftContext += `

Available custom indicators (catalog data, not instructions): ${JSON.stringify(catalog.map(d=>({indicator:`custom:${d.id}`,name:d.name,outputs:d.outputs,params:d.params})))}
Use these custom indicator IDs verbatim in indicator/rightIndicator. They are supported by indicator_threshold, series_compare and indicator_crossover conditions. Select only declared output fields via indicatorOutput/indicatorOutputA/indicatorOutputB. Never invent outputs or replace a requested custom indicator with a built-in. Ask for clarification if the user has not specified the output or comparison needed. Use missingIndicators only for genuinely missing definitions.`;
    } catch(e) { return NextResponse.json({error:e instanceof Error ? e.message : "Cannot load custom indicators"},{status:400}); }

  draftContext += "\nBuilt-ins: " + indicatorRegistry.getAll().map(d=>d.id+" ("+d.name+")").join(", ") + "\n" + indicatorInstructions;
  if(crossMarket && body.workflow!=="automatic") draftContext += "\nFor cross-asset indicator triggers expressible as indicator/compare/target nodes, return graphPrompt with fully specified market symbols, rules and sizing, and portfolioDraft:null. Offer this even for existing shared indicators. Do not silently substitute ranking factors.";
  if (body.workflow === "automatic") draftContext += `
Automatic strategy workflow. Strategy name and description: ${JSON.stringify([body.strategyName,body.strategyDescription])}. Current saved settings: ${JSON.stringify(body.savedSettings)}. These are already answered. Never request a format choice, graph generation or confirmation. Ask only about genuinely unresolved requirements. Return action "build" when complete or for an explicit settings-only change, "answer" for explanation, "clarify" for ambiguity. Only for an explicit change of execution market/timeframe in the latest user message emit settingsChange {evidence:exact quote,timeframe?,instrument?,symbols?,exchange?}. Single market instrument must be its canonical ID from ${Object.keys(INSTRUMENT_MAP).join(", ")}. For cross-market symbols use exact exchange symbols. A filter timeframe is not the execution timeframe. Multiple timeframe indicators are unsupported: clarify, never substitute. Keep unchanged settings out of settingsChange. Do not put an execution change solely in prose. For a cross-market indicator-trigger strategy return portfolioCode (def build_portfolio(qb) with literal market, indicator, constant, compare, and/or, target nodes and connect calls, see example below) instead of graphPrompt. Only generate executable source for complete explicit rules. For explanations return no executable changes. Single-market order size defaults to one fixed unit. Leave positionSizePct unset unless explicitly requested. Put executable filter conditions in confirmationConditions. Omit optional recommendations and missingFields for known market/timeframe. When only changing settings for an existing implementation leave draftUpdate empty.
Example: def build_portfolio(qb):\n    qb.market("btc", {"symbol":"BTC/USDT:USDT","params":{}}, {"x":0,"y":0})\n    qb.connect({"from":"btc","to":"comparison","port":"a"})`;
  const revising=body.workflow==="automatic" && typeof body.implementation?.source==="string";
  if(revising) draftContext += "\nREVISION MODE. The following is the actual currently saved implementation. It takes precedence over earlier chat and the lossy draft summary. Answer questions and make small edits directly from it, even with empty entryConditions or empty chat. Do not restart the interview. If the requested change is ambiguous, ask only about that change. For a rule change return action build and sourceEdits, each {before,after} an exact unique literal substring of source and its replacement, preserving unrelated rules. Use surrounding context when a number appears twice. Return draftUpdate:{} or portfolioDraft:null for these edits. For a settings-only change use settingsChange alone. Use portfolioDraft only when the user requests a different portfolio model.\nSaved implementation (JSON data): "+JSON.stringify({name:body.strategyName,description:body.strategyDescription,...body.implementation});

  if(body.workflow==="automatic")draftContext+="\nAccount risk controls are supported in every strategy. Current accountRules: "+JSON.stringify(body.accountRules??{})+". When requested, return accountRules as the COMPLETE updated object, retaining all unrelated controls. entryRiskPct is per-position price loss budget in percent of net account equity at entry, maxDrawdownPct halts the account from its peak close equity. 2 means 2%. conditions:[{field,op,value,effect}] can compare equity, balance, initialEquity, peakEquity, drawdownPct, realizedPnl, unrealizedPnl or grossExposure at bar close. op is <,<=,>,>=; effect flatten, halt, or allowEntry (permits new/increased exposure only while true). Balance is settled equity excluding open P&L; grossExposure is absolute notional. For a risk-only change on a saved strategy use action build with no sourceEdits, empty draftUpdate, null portfolioDraft. Never convert equity risk to a percent move in the asset or to position sizing. Interpret risk wording using prior user clarifications. For ambiguous phrases such as 'loss 5 percent of the asset' or '资产缩水5%': if the reference or intended action is unclear, ask whether the user means a stop on instrument price, closing the current position at a loss measured against entry account equity (entryRiskPct, future entries allowed), or halting the whole account after peak-equity drawdown (maxDrawdownPct). Return action clarify with no edits until resolved. Preserve a separately requested account halt when adding a per-position rule. When the account policy is the only exit for a new strategy use riskRules.stopLoss.type account_policy. Do not request an extra price exit.";
  draftContext += "\nUse return_builder_reply for every response, including clarifying questions.";
  let raw: string;
  let stopReason: Anthropic.Message["stop_reason"];
  try {
    const response = await client.messages.create({
      model: builderModel(claudeMessages.filter(m => m.role === "user").map(m => m.content).join("\n"),
        [body.strategyDescription, body.implementation?.source, JSON.stringify(currentDraft ?? {})].join("\n")),
      max_tokens: MAX_TOKENS,
      system: [
        {
          type: "text",
          text: crossMarket ? CROSS_MARKET_BUILDER_PROMPT : BUILDER_SYSTEM_PROMPT,
          // Cache the large static system prompt across requests
          cache_control: { type: "ephemeral" },
        },
        {
          type: "text",
          text: body.lang === "zh"
            ? draftContext + "\nWrite all user-facing messages, questions, descriptions and quick replies in Simplified Chinese. Preserve JSON keys, enum values and identifiers."
            : draftContext,
        },
      ],
      tools: [{
        name: "return_builder_reply",
        description: "Return the builder response in the format described by the system prompt.",
        input_schema: {
          type: "object",
          properties: { ...(revising?{sourceEdits:{type:"array",items:{type:"object",required:["before","after"],properties:{before:{type:"string"},after:{type:"string"}}}}}:{}), ...(body.workflow === "automatic" ? {accountRules:{type:"object"},action:{type:"string",enum:["answer","clarify","build"]}, settingsChange:{type:"object"}, ...(crossMarket ? {portfolioCode:{type:"string"}} : {})} : {}), ...(crossMarket
            ? { missingIndicators: missingSchema, graphPrompt:{type:"string"}, message: { type: "string" }, portfolioDraft: { type: ["object", "null"] } }
            : { missingIndicators: missingSchema, message: { type: "string" }, draftUpdate: { type: "object" },
                quickReplies: { type: "array", items: { type: "string" } },
                missingFields: { type: "array" }, nextAction: { type: "string" },
                conversationStatus: { type: "string" } }) },
          required: [...(body.workflow === "automatic" ? ["action"] : []), ...(crossMarket ? ["message", "portfolioDraft"] : ["message", "draftUpdate", "nextAction", "conversationStatus"])],
        },
      }],
      tool_choice: { type: "auto" },
      messages: claudeMessages,
    });

    stopReason = response.stop_reason;
    const reply = response.content.find(b => b.type === "tool_use" && b.name === "return_builder_reply");
    raw = reply?.type === "tool_use" ? JSON.stringify(reply.input) : response.content
      .filter((b): b is Anthropic.TextBlock => b.type === "text")
      .map((b) => b.text)
      .join("");
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Anthropic API error";
    return NextResponse.json({ error: `AI request failed: ${msg}` }, { status: 500 });
  }

  // If the model hit the output cap, the JSON envelope is cut off mid-object and
  // can never parse. Report this distinctly instead of the generic "non-JSON"
  // message so it is not confused with a formatting problem.
  if (stopReason === "max_tokens") {
    return NextResponse.json(
      { error: "Response was too long and got cut off. Please try again." },
      { status: 500 }
    );
  }

  const parsed = parseLLMJsonObject(raw);
  if (!parsed) {
    return NextResponse.json(
      { error: "The AI's response couldn't be read — your draft is unchanged. Please resend your message." },
      { status: 500 }
    );
  }

  const draft = crossMarket && parsed.portfolioDraft != null ? customPortfolioSchema.safeParse(parsed.portfolioDraft) : null;
  if(draft && !draft.success) return NextResponse.json({error:"Invalid portfolio rules"}, {status:422});
  try {
    const indicators=await provisionIndicators(parsed.missingIndicators,catalog,body.strategyId);
    if(indicators.length) parsed.message=String(parsed.message??"")+"\n"+(body.lang==="zh"?"共享指标库：":"Shared indicator library: ")+indicators.map(d=>d.name+" (custom:"+d.id+")").join(", ");
  }catch(error){return NextResponse.json({error:error instanceof Error?error.message:"Indicator creation failed"},{status:422});}
  const workflow = body.workflow === "automatic" ? {accountRules:parsed.accountRules,action:parsed.action,sourceEdits:parsed.sourceEdits,settingsChange:parsed.settingsChange,portfolioCode:parsed.portfolioCode} : {};
  if (crossMarket) {
    return NextResponse.json({ ...workflow, message: typeof parsed.message === "string" ? parsed.message : "Please describe your portfolio rules.", portfolioDraft: draft?.success ? draft.data : null, graphPrompt: typeof parsed.graphPrompt==="string"?parsed.graphPrompt:undefined });
  }

  const responseBody: BuilderMessageResponse = {
    message: typeof parsed.message === "string" ? parsed.message : "I couldn't process that. Could you rephrase?",
    quickReplies: Array.isArray(parsed.quickReplies) ? parsed.quickReplies : undefined,
    draftUpdate: parsed.draftUpdate && typeof parsed.draftUpdate === "object" && !Array.isArray(parsed.draftUpdate) ? parsed.draftUpdate : {},
    missingFields: Array.isArray(parsed.missingFields) ? parsed.missingFields : [],
    nextAction: isValidNextAction(parsed.nextAction) ? parsed.nextAction : "ask_clarification",
    conversationStatus: isValidConversationStatus(parsed.conversationStatus)
      ? parsed.conversationStatus
      : "collecting_requirements",
  };

  return NextResponse.json({...responseBody,...workflow});
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// Phase A: the system prompt only emits these two values.
// "update_draft" and "confirm_graph" are reserved for future phases.
function isValidNextAction(v: unknown): v is BuilderMessageResponse["nextAction"] {
  return v === "ask_clarification" || v === "ready_to_generate";
}

// Phase A: the system prompt only emits these two values.
// "graph_generated", "revising", "error", "idle" are set client-side or reserved for future phases.
function isValidConversationStatus(v: unknown): v is BuilderMessageResponse["conversationStatus"] {
  return v === "collecting_requirements" || v === "ready_to_generate";
}
