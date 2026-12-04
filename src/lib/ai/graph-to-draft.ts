import type { StrategyGraph, StrategyNode, StrategyEdge } from "@/lib/strategy/graphTypes";
import type {
  StrategyDraft,
  StrategyDraftCondition,
  StrategyDraftRiskRule,
} from "@/types/ai-builder";
import { EMPTY_DRAFT } from "./ai-builder-state";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Reverse-engineers a StrategyDraft from an existing StrategyGraph.
 * Used to seed the AI Builder conversation when the user opens the panel
 * with a non-empty canvas, enabling conversational revision.
 *
 * Information loss is expected: confirmation vs entry distinction is gone,
 * NOT gates produce a warning and are skipped, and complex custom conditions
 * can't be fully reconstructed. The draft is good enough for the AI to reason
 * about what exists and what the user wants to change.
 */
export function graphToStrategyDraft(graph: StrategyGraph): StrategyDraft {
  if (graph.nodes.length === 0) return { ...EMPTY_DRAFT };

  // ── Index structures ──────────────────────────────────────────────────────
  const nodeMap = new Map<string, StrategyNode>();
  const reverseAdj = new Map<string, string[]>();          // target → [source ids]
  const incomingEdges = new Map<string, StrategyEdge[]>(); // target → [edges]

  for (const node of graph.nodes) {
    nodeMap.set(node.id, node);
    reverseAdj.set(node.id, []);
    incomingEdges.set(node.id, []);
  }
  for (const edge of graph.edges) {
    reverseAdj.get(edge.target)?.push(edge.source);
    incomingEdges.get(edge.target)?.push(edge);
  }

  // ── Traverse ──────────────────────────────────────────────────────────────
  const entryConditions: StrategyDraftCondition[] = [];
  const exitConditions: StrategyDraftCondition[] = [];
  let riskRules: StrategyDraftRiskRule | undefined;
  let direction: "long" | "short" | "both" | undefined;
  const warnings: string[] = [];

  const entryVisited = new Set<string>();
  const exitVisited = new Set<string>();

  const openNodes = graph.nodes.filter(node => node.type === "open_position");
  const quantity = openNodes[0]?.data.qty;
  if (quantity !== undefined && openNodes.every(node => node.data.qty === quantity && !node.data.stagedExit?.riskCash && !node.data.stagedExit?.riskPct)) {
    riskRules = { fixedQuantity: quantity };
  }

  const entry = openNodes[0];
  if (entry?.data.qtyType === "stopRisk" && entry.data.riskBudgetPct && openNodes.every(n => n.data.riskBudgetPct === entry.data.riskBudgetPct))
    riskRules = {positionSizing:{kind:"stopRisk",riskPct:entry.data.riskBudgetPct}};
  const edgeFor = (id: string) => incomingEdges.get(id)?.find(e => e.targetHandle === "allocation");
  if (entry?.data.equityFraction && openNodes.every(n => n.data.equityFraction === entry.data.equityFraction)) {
    riskRules = { positionSizePct: entry.data.equityFraction * 100 };
  }
  const edge = entry && edgeFor(entry.id);
  const source = edge && nodeMap.get(edge.source);
  if (edge && source?.type === "indicator" && entry.data.allocationUnit && openNodes.every(n => {
    const input = edgeFor(n.id);
    return input?.source === source.id && input.sourceHandle === edge.sourceHandle && n.data.allocationUnit === entry.data.allocationUnit;
  })) {
    riskRules = { positionSizing: { kind: "indicator", indicator: source.data.indicatorId, params: source.data.params,
      output: edge.sourceHandle ?? undefined, unit: entry.data.allocationUnit } };
  }

  for (const node of graph.nodes) {
    if (node.type === "open_position") {
      const data = node.data as { side: "long" | "short" };
      direction = direction === undefined
        ? data.side
        : direction !== data.side
          ? "both"
          : direction;

      for (const input of incomingEdges.get(node.id) ?? []) {
        if (input.targetHandle === "allocation") continue;
        collectConditions(input.source, nodeMap, reverseAdj, incomingEdges, entryConditions, entryVisited, warnings);
      }
    }

    if (node.type === "close_position") {
      for (const srcId of reverseAdj.get(node.id) ?? []) {
        collectConditions(srcId, nodeMap, reverseAdj, incomingEdges, exitConditions, exitVisited, warnings);
      }
    }

    if (node.type === "set_risk") {
      const data = node.data as { slPct?: number; tpPct?: number; accountPolicy?:boolean };
      // Merge multiple set_risk nodes — first non-null value for each field wins.
      // Skip empty set_risk nodes (neither field set) to avoid a truthy-but-empty riskRules.
      if (data.accountPolicy || data.slPct != null || data.tpPct != null) {
        riskRules = {
          ...riskRules,
          stopLoss: riskRules?.stopLoss ?? (data.slPct != null ? { type: "pct", value: data.slPct } : data.accountPolicy ? {type:"account_policy"} : undefined),
          takeProfit: riskRules?.takeProfit ?? (data.tpPct != null ? { type: "pct", value: data.tpPct } : undefined),
        };
      }
    }
  }

  if (entryConditions.length === 0 && exitConditions.length === 0 && !riskRules) {
    warnings.push(
      "The draft summary omits some graph rules. Consult the saved implementation for the complete logic."
    );
  }

  return {
    ...EMPTY_DRAFT,
    direction,
    entryConditions,
    exitConditions,
    riskRules,
    assumptions: ["Imported from existing strategy canvas"],
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Internal traversal
// ---------------------------------------------------------------------------

function collectConditions(
  nodeId: string,
  nodeMap: Map<string, StrategyNode>,
  reverseAdj: Map<string, string[]>,
  incomingEdgesMap: Map<string, StrategyEdge[]>,
  out: StrategyDraftCondition[],
  visited: Set<string>,
  warnings: string[]
): void {
  if (visited.has(nodeId)) return;
  visited.add(nodeId);

  const node = nodeMap.get(nodeId);
  if (!node) return;

  switch (node.type) {
    case "and":
      for (const srcId of reverseAdj.get(nodeId) ?? []) {
        collectConditions(srcId, nodeMap, reverseAdj, incomingEdgesMap, out, visited, warnings);
      }
      break;

    case "or":
      // OR semantics cannot be fully expressed in the draft's flat condition lists.
      // Collect the branches so the AI can see them, but warn about the limitation.
      warnings.push(
        "An OR gate was found — conditions from both branches are listed, but their OR relationship cannot be fully represented in the draft."
      );
      for (const srcId of reverseAdj.get(nodeId) ?? []) {
        collectConditions(srcId, nodeMap, reverseAdj, incomingEdgesMap, out, visited, warnings);
      }
      break;

    case "not":
      warnings.push(
        "A NOT gate was found in the canvas — it could not be imported into the draft. Add it manually after regenerating."
      );
      break;

    case "compare":
    case "cross": {
      const cond = nodeToCondition(nodeId, node, nodeMap, incomingEdgesMap, warnings);
      if (cond) out.push(cond);
      break;
    }

    default:
      break;
  }
}

function nodeToCondition(
  nodeId: string,
  node: StrategyNode,
  nodeMap: Map<string, StrategyNode>,
  incomingEdgesMap: Map<string, StrategyEdge[]>,
  warnings: string[]
): StrategyDraftCondition | null {
  if (node.type === "compare") {
    return buildCompareCondition(nodeId, node, nodeMap, incomingEdgesMap, warnings);
  }
  if (node.type === "cross") {
    return buildCrossCondition(nodeId, node, nodeMap, incomingEdgesMap, warnings);
  }
  return null;
}

function buildCompareCondition(
  nodeId: string,
  node: StrategyNode,
  nodeMap: Map<string, StrategyNode>,
  incomingEdgesMap: Map<string, StrategyEdge[]>,
  warnings: string[]
): StrategyDraftCondition | null {
  const data = node.data as { op: string; rightValue?: number; rightType?: string };
  const op = data.op as StrategyDraftCondition["comparator"];
  const threshold = typeof data.rightValue === "number" ? data.rightValue : undefined;

  const edges = incomingEdgesMap.get(nodeId) ?? [];
  // Resolve left (series) input by handle name; fall back to first edge.
  // Draft-to-graph always produces a single edge with no targetHandle (the left/series side).
  // User-built series-vs-series compares use targetHandle "left" and "right".
  const leftEdge =
    edges.find((e) => e.targetHandle === "left") ??
    edges.find((e) => !e.targetHandle) ??
    edges[0];
  const sourceId = leftEdge?.source;
  const sourceNode = sourceId ? nodeMap.get(sourceId) : undefined;

  if (!sourceNode) {
    return { type: "custom", description: `Unknown ${data.op} ${threshold ?? "?"}` };
  }

  // Series-vs-series compare: right side is another node, not a fixed number.
  if (data.rightType === "series") {
    const rightEdge = edges.find((e) => e.targetHandle === "right");
    const rightNode = rightEdge ? nodeMap.get(rightEdge.source) : undefined;
    const leftDesc = describeSourceNode(sourceNode);
    const rightDesc = rightNode ? describeSourceNode(rightNode) : "another series";

    // Extract right-side info
    let rightIndicator: string | undefined;
    let rightParams: Record<string, number | string> | undefined;
    const indicatorOutputB = rightEdge?.sourceHandle ?? undefined;

    if (rightNode?.type === "indicator") {
      const d = rightNode.data as { indicatorId: string; params?: Record<string, number | string>; indicatorName?: string };
      // Use indicatorId (registry key) not indicatorName so NAME_TO_ID can resolve it on re-import
      rightIndicator = d.indicatorId.toUpperCase();
      rightParams = d.params;
    }

    // Left-side info
    let leftIndicatorKey: string | undefined;
    let leftParams: Record<string, number | string> | undefined;
    const indicatorOutput = leftEdge?.sourceHandle ?? undefined;

    if (sourceNode.type === "indicator") {
      const d = sourceNode.data as { indicatorId: string; params?: Record<string, number | string>; indicatorName?: string };
      leftIndicatorKey = d.indicatorId.toUpperCase();
      leftParams = d.params;
    }

    if (sourceNode.type === "price" && rightIndicator) {
      // price vs indicator band — canonical series_compare case
      // Preserve the price field so the round-trip rebuilds the same node (default "close")
      const priceField = (sourceNode.data as { field?: string }).field ?? "close";
      return {
        type: "series_compare",
        description: `${leftDesc} ${op} ${rightIndicator}${indicatorOutputB ? ` (${indicatorOutputB})` : ""}`,
        indicator: rightIndicator,
        params: rightParams,
        comparator: op,
        indicatorOutputB,
        priceField,
      };
    }

    if (leftIndicatorKey && rightIndicator) {
      // indicator A vs indicator B
      return {
        type: "series_compare",
        description: `${leftDesc} ${op} ${rightDesc}`,
        indicator: leftIndicatorKey,
        params: leftParams,
        comparator: op,
        indicatorOutput,
        rightIndicator,
        rightParams,
        indicatorOutputB,
      };
    }

    // Could not identify both sides — fall back to custom
    warnings.push(
      `Series-vs-series compare (${leftDesc} ${op} ${rightDesc}) imported as custom — verify after import.`
    );
    return {
      type: "custom",
      description: `${leftDesc} ${op} ${rightDesc}`,
      comparator: op,
    };
  }

  switch (sourceNode.type) {
    case "rsi": {
      const rsiData = sourceNode.data as { period?: number };
      const period = rsiData.period ?? 14;
      return {
        type: "indicator_threshold",
        description: `RSI(${period}) ${op} ${threshold ?? "?"}`,
        indicator: "RSI",
        params: { period },
        comparator: op,
        threshold,
        thresholdType: "fixed",
      };
    }

    case "indicator": {
      const indData = sourceNode.data as {
        indicatorId: string;
        params?: Record<string, number | string>;
        indicatorName?: string;
      };
      const displayName = indData.indicatorName ?? indData.indicatorId.toUpperCase();
      const indicatorKey = indData.indicatorId.toUpperCase(); // stable for NAME_TO_ID lookup on re-import
      const params = indData.params ?? {};
      const paramStr = Object.entries(params)
        .filter(([, v]) => v != null)
        .map(([k, v]) => `${k}:${v}`)
        .join(", ");
      return {
        type: "indicator_threshold",
        description: `${displayName}(${paramStr || "default"}) ${op} ${threshold ?? "?"}`,
        indicator: indicatorKey,
        params,
        comparator: op,
        threshold,
        thresholdType: "fixed",
      };
    }

    case "price": {
      const priceData = sourceNode.data as { field?: string };
      return {
        type: "price_level",
        description: `Price ${priceData.field ?? "close"} ${op} ${threshold ?? "?"}`,
        comparator: op,
        threshold,
        thresholdType: "fixed",
      };
    }

    case "volume":
      return {
        type: "volume_spike",
        description: `Volume ${op} ${threshold ?? "?"}`,
        comparator: op,
        threshold,
        thresholdType: "fixed",
      };

    default:
      return {
        type: "custom",
        description: `${sourceNode.type} ${op} ${threshold ?? "?"}`,
      };
  }
}

function buildCrossCondition(
  nodeId: string,
  node: StrategyNode,
  nodeMap: Map<string, StrategyNode>,
  incomingEdgesMap: Map<string, StrategyEdge[]>,
  warnings: string[]
): StrategyDraftCondition | null {
  const crossData = node.data as { direction: "crossUp" | "crossDown" };
  const edges = incomingEdgesMap.get(nodeId) ?? [];

  const aEdge = edges.find((e) => e.targetHandle === "a");
  const bEdge = edges.find((e) => e.targetHandle === "b");

  // Detect same-source indicator crossover (e.g. MACD line vs signal line from one indicator node)
  if (aEdge && bEdge && aEdge.source === bEdge.source) {
    const sourceNode = nodeMap.get(aEdge.source);
    if (sourceNode?.type === "indicator") {
      const d = sourceNode.data as { indicatorId: string; params?: Record<string, number | string>; indicatorName?: string };
      const displayName = d.indicatorName ?? d.indicatorId.toUpperCase();
      const indicatorKey = d.indicatorId.toUpperCase(); // stable for NAME_TO_ID lookup on re-import
      const paramStr = Object.entries(d.params ?? {})
        .filter(([, v]) => v != null)
        .map(([k, v]) => `${k}:${v}`)
        .join(", ");
      return {
        type: "indicator_crossover",
        description: `${displayName}(${paramStr || "default"}) ${crossData.direction === "crossUp" ? "bullish" : "bearish"} crossover`,
        indicator: indicatorKey,
        params: d.params ?? {},
        comparator: crossData.direction === "crossUp" ? ">" : "<",
        indicatorOutputA: aEdge.sourceHandle,
        indicatorOutputB: bEdge.sourceHandle,
      };
    }
  }

  const bSourceNode = bEdge ? nodeMap.get(bEdge.source) : undefined;

  let indDisplayName = "SMA";
  let indKey = "SMA"; // stable for NAME_TO_ID lookup on re-import
  let indParams: Record<string, number | string> = { period: 20 };
  let resolved = false;

  if (bSourceNode?.type === "indicator") {
    const d = bSourceNode.data as {
      indicatorId: string;
      params?: Record<string, number | string>;
      indicatorName?: string;
    };
    indDisplayName = d.indicatorName ?? d.indicatorId.toUpperCase();
    indKey = d.indicatorId.toUpperCase();
    indParams = d.params ?? {};
    resolved = true;
  } else if (bSourceNode?.type === "rsi") {
    indDisplayName = "RSI";
    indKey = "RSI";
    indParams = { period: (bSourceNode.data as { period?: number }).period ?? 14 };
    resolved = true;
  }

  if (!resolved) {
    warnings.push(
      "A crossover node's indicator input could not be identified — defaulted to SMA(20). Verify after import."
    );
  }

  const direction = crossData.direction === "crossUp" ? "crosses above" : "crosses below";
  const paramStr = Object.entries(indParams)
    .filter(([, v]) => v != null)
    .map(([k, v]) => `${k}:${v}`)
    .join(", ");

  return {
    type: "crossover",
    description: `Price ${direction} ${indDisplayName}(${paramStr || "default"})`,
    indicator: indKey,
    params: indParams,
    comparator: crossData.direction === "crossUp" ? ">" : "<",
  };
}

// Returns a short human-readable label for a source node (used in condition descriptions).
function describeSourceNode(node: StrategyNode): string {
  switch (node.type) {
    case "rsi": {
      const d = node.data as { period?: number };
      return `RSI(${d.period ?? 14})`;
    }
    case "indicator": {
      const d = node.data as { indicatorName?: string; indicatorId?: string };
      return d.indicatorName ?? d.indicatorId?.toUpperCase() ?? "indicator";
    }
    case "price": {
      const d = node.data as { field?: string };
      return `price.${d.field ?? "close"}`;
    }
    case "volume":
      return "volume";
    default:
      return node.type;
  }
}

// ---------------------------------------------------------------------------
// Trigger descriptions (trade records)
// ---------------------------------------------------------------------------

const LEVEL_PORTS = new Set(["allocation", "stop", "first", "final"]);

/**
 * Plain-language description of the condition that fires an action node
 * (open_position / close_position / set_risk), e.g.
 * "RSI(14) < 30 AND price.close > SMA". Returns null when the node has no
 * condition inputs (or is not in the graph). Recorded with each backtest
 * trade so the trade list keeps describing the rule that actually fired,
 * even after the strategy is edited.
 */
export function describeTrigger(graph: StrategyGraph, actionNodeId: string): string | null {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  if (!nodeMap.has(actionNodeId)) return null;
  const incoming = new Map<string, StrategyEdge[]>();
  for (const edge of graph.edges) {
    const list = incoming.get(edge.target) ?? [];
    list.push(edge);
    incoming.set(edge.target, list);
  }
  const warnings: string[] = [];
  const describe = (id: string, seen: Set<string>, nested: boolean): string | null => {
    if (seen.has(id)) return null;
    const node = nodeMap.get(id);
    if (!node) return null;
    const next = new Set(seen).add(id);
    switch (node.type) {
      case "and":
      case "or": {
        const parts = (incoming.get(id) ?? [])
          .map((e) => describe(e.source, next, true))
          .filter((p): p is string => !!p);
        if (parts.length === 0) return null;
        const joined = parts.join(node.type === "and" ? " AND " : " OR ");
        return nested && parts.length > 1 ? `(${joined})` : joined;
      }
      case "not": {
        const inner = (incoming.get(id) ?? []).map((e) => describe(e.source, next, true)).find(Boolean);
        return inner ? `NOT ${inner}` : null;
      }
      case "compare":
      case "cross":
        return nodeToCondition(id, node, nodeMap, incoming, warnings)?.description ?? null;
      default:
        return describeSourceNode(node);
    }
  };
  const parts = (incoming.get(actionNodeId) ?? [])
    .filter((e) => !LEVEL_PORTS.has(e.targetHandle ?? ""))
    .map((e) => describe(e.source, new Set([actionNodeId]), false))
    .filter((p): p is string => !!p);
  return parts.length ? parts.join(" AND ") : null;
}
