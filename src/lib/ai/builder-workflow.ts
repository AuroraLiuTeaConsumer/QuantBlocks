import { applyPositionSizing, positionSizingSchema } from "./position-sizing";
import { stagedEntrySchema, stagedEntryGraph } from "./staged-entry";
import {accountRulesSchema,type AccountRules} from "../strategy/account-rules";
import { sourceEditsSchema, patchImplementation } from "./saved-implementation";
import { isDeepStrictEqual } from "node:util";
import type { Strategy } from "@prisma/client";
import { z } from "zod";
import { TIMEFRAMES, resolveInstrument } from "../market-data/types";
import { graphToStrategyDraft } from "./graph-to-draft";
import { StrategyGraphSchema } from "../strategy/graphTypes";
import { graphToPython, pythonToGraph } from "../strategy/python-source";
import { validateGraph } from "../strategy/validator";
import { draftToCustomGraph } from "./custom-graph";
import { normalizeDraft, mergeDraftUpdate, isDraftReady } from "./ai-builder-state";
import { validateStrategyDraft } from "./validate-draft";
import { aiCustomIndicators } from "./custom-indicators";
import { universeSchema, parseCrossMarketConfig } from "../strategy/cross-market/config";
import type { MarketGraph } from "../strategy/cross-market/graph";
import { portfolioSource } from "../strategy/cross-market/python-source";
import { readPortfolioSource } from "../strategy/cross-market/read-source";
import { customPortfolioSchema } from "../strategy/cross-market/custom";
import type { StrategyDraft } from "@/types/ai-builder";

const changes = z
  .object({
    evidence: z.string().min(1),
    instrument: z.string().optional(),
    timeframe: z.enum(TIMEFRAMES).optional(),
    symbols: z.array(z.string().min(1)).min(2).nullable().optional(),
    exchange: universeSchema.shape.exchange.removeDefault().optional(),
  })
  .strict();
export type Selection = {
  instrument: string;
  timeframe: string;
  universe?: ReturnType<typeof universeSchema.parse>;
};
export function savedSelection(s: Strategy): Selection {
  return {
    instrument: s.instrument,
    timeframe: s.timeframe,
    ...(s.language === "cross_market" ? { universe: universeSchema.parse(s.universe) } : {}),
  };
}
function normalizeTimeWords(text: string) {
  return text
    .toLowerCase()
    .replace(/(\d+)\s*[- ]?\s*(?:minutes?|mins?|分钟)/g, "$1m")
    .replace(/(\d+)\s*[- ]?\s*(?:hours?|hrs?|小时)/g, "$1h")
    .replace(/(\d+)\s*[- ]?\s*(?:days?|天|日)/g, "$1d")
    .replace(/daily|日线/g, "1d")
    .replace(/hourly|小时线/g, "1h")
    .replace(/(\d+)\s+([mhd])/g, "$1$2");
}

export function matchesInstrument(value: unknown, id: string) {
  const mapping = typeof value === "string" ? resolveInstrument(id) : null;
  if (typeof value !== "string" || !mapping) return false;
  const symbol = mapping.symbol;
  const pair = symbol.split(":")[0];
  return [id, symbol, pair, pair.replace("/", ""), pair.split("/")[0]].includes(
    value.trim().toUpperCase(),
  );
}
export function resolveSelection(base: Selection, raw: unknown, message: string): Selection {
  const change =
    raw == null || (typeof raw === "object" && !Object.keys(raw).length)
      ? ({ evidence: "" } as z.infer<typeof changes>)
      : changes.parse(raw);
  if (change.evidence && !message.toLowerCase().includes(change.evidence.toLowerCase()))
    throw Error("The requested market or timeframe is unclear.");
  const quoted = normalizeTimeWords(change.evidence ?? "");
  if (
    change.timeframe &&
    !new RegExp("(?<![0-9])" + change.timeframe + "(?![a-z0-9])", "i").test(quoted)
  )
    throw Error("The quoted execution timeframe does not match the requested change.");
  const instruction = normalizeTimeWords(message);
  const explicit = instruction.match(
    /^(?:please\s+)?(?:trade on|switch execution to|set (?:the )?(?:execution )?timeframe to)\s+(\d+[mhd])\b(?!\s+(?:filter|indicator|trend))|^(?:将交易周期改为|交易周期设为|切换交易周期到)\s*(\d+[mhd])/i,
  );
  const multipleChoices = /(?:\bor\b|或者|还是)\s*\d+\s*[mhd]/i.test(instruction);
  if (explicit && multipleChoices) {
    if (change.timeframe) throw Error("Please choose one execution timeframe.");
    return base;
  }
  const requested = explicit?.[1] ?? explicit?.[2];
  if (requested) {
    if (
      !TIMEFRAMES.some((tf) => tf === requested) ||
      (change.timeframe && change.timeframe !== requested)
    )
      throw Error("Unsupported or conflicting execution timeframe.");
    change.timeframe = z.enum(TIMEFRAMES).parse(requested);
  } else if (
    change.timeframe &&
    /(?:filter|indicator|过滤|指标)/i.test(message) &&
    !/(?:execut(?:ion|e)|trade on|trading timeframe|交易周期)/i.test(message)
  ) {
    throw Error("Please distinguish the execution timeframe from the indicator timeframe.");
  }
  const timeframe = change.timeframe ?? base.timeframe;
  if (base.universe) {
    if (change.instrument) throw Error("Use the portfolio universe to select markets.");
    return {
      ...base,
      timeframe,
      universe: universeSchema.parse({
        ...base.universe,
        timeframe,
        ...(change.exchange && { exchange: change.exchange }),
        ...(change.symbols !== undefined && { symbols: change.symbols ?? undefined }),
      }),
    };
  }
  if (
    change.symbols ||
    change.exchange ||
    (change.instrument && !resolveInstrument(change.instrument))
  )
    throw Error("Unsupported execution market.");
  return { instrument: change.instrument ?? base.instrument, timeframe };
}

export const builderReply = z.object({
  accountRules:accountRulesSchema.optional(),
  /** Partial backtest setup patch; merged with the saved setup and re-validated. */
  backtestSettings: z.record(z.string(), z.unknown()).optional(),
  action: z.enum(["answer", "clarify", "build"]),
  message: z.string().min(1),
  draftUpdate: z.record(z.string(), z.unknown()).optional(),
  settingsChange: z.unknown().optional(),
  quickReplies: z.array(z.string()).optional(),
  portfolioDraft: customPortfolioSchema.nullish(),
  sourceEdits: sourceEditsSchema.optional(),
  stagedEntry: stagedEntrySchema.optional(),
  positionSizing: positionSizingSchema.optional(),
  portfolioCode: z.string().max(50000).optional(),
});
export type Reply = z.infer<typeof builderReply>;
export const runOptions = z.object({
  startTime: z.string().datetime().optional(),
  endTime: z.string().datetime().optional(),
  initialCapital: z.number().positive().optional(),
  feeBps: z.number().nonnegative().optional(),
  slippageBps: z.number().nonnegative().optional(),
  trainFraction: z.number().gt(0).lt(1).optional(),
  includeFunding: z.boolean().optional(),
});
export type TurnState = {
  accountRules?:AccountRules;
  revision?: string;
  draft?: StrategyDraft;
  selection?: Selection;
  saved?: string;
  suggestions?: string[];
  options?: z.infer<typeof runOptions>;
  result?: {
    id: string;
    market: string;
    timeframe: string;
    startTime: string | null;
    endTime: string | null;
    /** Set when the data covers less than the requested window (the dates that were asked for). */
    requestedStartTime?: string;
    requestedEndTime?: string;
  };
};
export function currentDraft(s: Strategy, previous?: TurnState) {
  const same = previous?.revision === s.updatedAt.toISOString();
  const selection = (same && previous?.selection) || savedSelection(s);
  const graph = StrategyGraphSchema.safeParse({ nodes: s.nodes, edges: s.edges });
  const draft = normalizeDraft(
    same && previous?.draft
      ? previous.draft
      : graph.success
        ? graphToStrategyDraft(graph.data)
        : {},
  );
  return {
    selection,
    draft: { ...draft, symbol: selection.instrument, timeframe: selection.timeframe },
  };
}
export function updateDraft(draft: StrategyDraft, reply: Reply, selection: Selection) {
  const next = mergeDraftUpdate(draft, reply.draftUpdate ?? {});
  if (reply.positionSizing) {
    const { fixedQuantity, positionSizePct, ...risk } = next.riskRules ?? {};
    next.riskRules = { ...risk, positionSizing: reply.positionSizing,
      ...(reply.positionSizing.kind === "stopRisk" && reply.positionSizing.stopPct != null && {stopLoss:{type:"pct",value:reply.positionSizing.stopPct}}) };
  }
  return { ...next, symbol: selection.instrument, timeframe: selection.timeframe };
}
export async function executablePatch(
  s: Strategy,
  draft: StrategyDraft,
  selection: Selection,
  reply: Reply,
  revising = false,
) {
  if (reply.action !== "build") return null;
  const sourcePatch = reply.sourceEdits ? await patchImplementation(s, selection, reply.sourceEdits) : undefined;
  if (sourcePatch && !reply.positionSizing) return sourcePatch;
  if (s.language === "cross_market") {
    const universe = selection.universe!;
    let kind = s.crossMarketKind,
      params = s.params;
    if (reply.portfolioDraft || reply.portfolioCode) {
      const model = reply.portfolioDraft;
      const graph: MarketGraph | null = model
        ? {
            nodes: [
              {
                id: "model",
                kind: "portfolio" as const,
                model: "custom-portfolio" as const,
                settings: model,
                x: 0,
                y: 0,
                params: {},
              },
            ],
            edges: [],
          }
        : await readPortfolioSource(reply.portfolioCode!, await aiCustomIndicators(s.id));
      if (!graph) throw Error("The proposed portfolio rules could not be validated.");
      if (
        graph.nodes.some(
          (n) => n.symbol && universe.symbols && !universe.symbols.includes(n.symbol),
        )
      )
        throw Error("A rule uses a market outside the selected universe.");
      kind = "python-portfolio";
      params = JSON.parse(
        JSON.stringify({
          code: portfolioSource(graph),
          warmupBars: 0,
          rebalanceEvery: model?.rebalanceEvery ?? 1,
          minUniverseSize: model?.minUniverseSize ?? 2,
          maxGrossLeverage: model?.maxGrossLeverage ?? 1,
          maxWeightPerAsset: model?.maxWeightPerAsset ?? 1,
        }),
      );
    } else if (isDeepStrictEqual(universe, s.universe)) return null;
    const config = parseCrossMarketConfig({
      crossMarketKind: kind,
      params,
      universe,
      customIndicators: s.customIndicators,
    });
    return {
      crossMarketKind: config.kind,
      params: config.params,
      universe: config.universe,
      timeframe: config.universe.timeframe,
    };
  }
  const settings = { instrument: selection.instrument, timeframe: selection.timeframe };
  const update = reply.draftUpdate ?? {};
  const riskDelta = z.object({
    positionSizePct: z.number().positive().max(100).optional(), fixedQuantity: z.number().positive().optional(),
  }).strict().safeParse(update.riskRules);
  const legacySizing = riskDelta.success && Object.keys(update).every(k => k === "riskRules") &&
    !(riskDelta.data.positionSizePct && riskDelta.data.fixedQuantity) && riskDelta.data;
  const sizing = reply.positionSizing ?? (!revising ? draft.riskRules?.positionSizing : undefined) ?? (legacySizing && legacySizing.positionSizePct != null
    ? { kind: "percent" as const, percent: legacySizing.positionSizePct }
    : legacySizing && legacySizing.fixedQuantity != null ? { kind: "fixed" as const, qty: legacySizing.fixedQuantity } : undefined);
  async function sizedGraph(graph: ReturnType<typeof StrategyGraphSchema.parse>, applySizing = true) {
    if (sizing && applySizing) applyPositionSizing(graph, sizing, sizing.kind === "indicator" ? await aiCustomIndicators(s.id) : []);
    const checked = validateGraph(graph);
    if (!checked.valid) throw Error(checked.errors.map(e => e.message).join(" "));
    return { ...settings, language: revising ? s.language : "python", ...graph, pythonCode: graphToPython(graph) };
  }
  if (revising && sizing) {
    const stopUpdate = z.object({stopLoss:z.object({type:z.literal("pct"),value:z.number()})}).strict().safeParse(update.riskRules);
    const matchingStop = sizing.kind === "stopRisk" && stopUpdate.success && sizing.stopPct === stopUpdate.data.stopLoss.value;
    if (!sourcePatch && (Object.keys(update).some(k => k !== "riskRules") || (update.riskRules && !riskDelta.success && !matchingStop)))
      throw Error("Supply source edits for changes outside position sizing.");
    const source = sourcePatch && "pythonCode" in sourcePatch ? sourcePatch.pythonCode : s.pythonCode;
    const graph = s.language === "graph" && !sourcePatch ? StrategyGraphSchema.parse({nodes:s.nodes,edges:s.edges})
      : typeof source === "string" ? pythonToGraph(source) : null;
    if (!graph) throw Error("For a Python signal function, edit its opening signal to return equity_fraction.");
    return sizedGraph(graph);
  }
  if (reply.stagedEntry) {
    if (revising) throw Error("Use source edits to revise an existing strategy.");
    const plan = reply.stagedEntry;
    if (draft.direction === "both" && (!plan.long || !plan.short))
      throw Error("Both long and short entry rules are required.");
    const graph = stagedEntryGraph(plan, await aiCustomIndicators(s.id));
    return sizedGraph(graph);
  }
  const rulesUpdated = Object.keys(reply.draftUpdate ?? {}).some((k) =>
    [
      "entryConditions",
      "exitConditions",
      "confirmationConditions",
      "riskRules",
      "filters",
      "direction",
    ].includes(k),
  );
  if (
    !rulesUpdated &&
    s.pythonCode?.trim() &&
    s.pythonCode.trim() !== "def build_strategy(qb):\n    pass" &&
    (s.timeframe !== settings.timeframe || s.instrument !== settings.instrument)
  )
    return settings;
  if (revising) {
    if (!rulesUpdated) return settings;
    throw Error("The proposed edit must identify the passage to change in the saved strategy.");
  }
  if (!isDraftReady(draft)) return null;
  const validation = validateStrategyDraft(draft);
  if (!validation.valid) throw Error(validation.errors.join(" "));
  if (draft.filters.length)
    throw Error(
      "The selected sizing or filter cannot be implemented exactly by this strategy compiler.",
    );
  const { graph, warnings } = draftToCustomGraph(
    { ...draft, warnings: [] },
    await aiCustomIndicators(s.id),
  );
  if (warnings.length) throw Error(warnings.join(" "));
  return sizedGraph(graph, !draft.riskRules?.positionSizing);
}
export function materiallyChanges(s: Strategy, patch: Record<string, unknown>) {
  return Object.entries(patch).some(([k, v]) => !isDeepStrictEqual(s[k as keyof Strategy], v));
}
