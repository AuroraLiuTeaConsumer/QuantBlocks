import { indicatorDefinition } from "../indicators/custom-node";
import {
  StrategyGraphSchema,
  NodeDataSchemas,
  DATA_NODE_TYPES,
  type NodeType,
  type StrategyNode,
  type StrategyEdge,
} from "./graphTypes";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ValidationError {
  code: string;
  message: string;
  nodeId?: string;
  edgeId?: string;
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function validateGraph(graph: unknown): ValidationResult {
  const errors: ValidationError[] = [];

  // 1. Schema validation
  const parsed = StrategyGraphSchema.safeParse(graph);
  if (!parsed.success) {
    return {
      valid: false,
      errors: parsed.error.issues.map((i) => ({
        code: "SCHEMA_ERROR",
        message: `${i.path.join(".")}: ${i.message}`,
      })),
    };
  }

  const { nodes, edges } = parsed.data;

  // 2. Unique node IDs + validate per-type data
  const nodeMap = new Map<string, StrategyNode>();
  for (const node of nodes) {
    if (nodeMap.has(node.id)) {
      errors.push({
        code: "DUPLICATE_NODE_ID",
        message: `Duplicate node id: ${node.id}`,
        nodeId: node.id,
      });
    }
    nodeMap.set(node.id, node);

    const dataSchema = NodeDataSchemas[node.type];
    const dataResult = dataSchema.safeParse(node.data);
    if (!dataResult.success) {
      errors.push({
        code: "INVALID_NODE_DATA",
        message: `Invalid data for node "${node.id}" (${node.type}): ${dataResult.error.issues.map((i) => i.message).join(", ")}`,
        nodeId: node.id,
      });
    }
  }

  for (const node of nodes) {
    if (node.type !== "indicator") continue;
    const def = indicatorDefinition(node.data);
    if (!def || (node.data.customDefinition && node.data.indicatorId !== `custom:${node.data.customDefinition.id}`)) {
      errors.push({code:"UNKNOWN_INDICATOR",nodeId:node.id,message:`Unknown or mismatched indicator on ${node.id}`});
      continue;
    }
    for (const edge of edges.filter(e=>e.source===node.id)) {
      const handle = edge.sourceHandle;
      if (edge.targetHandle === "allocation") {
        const output = def.outputs.find(o => o.name === handle) ?? (def.outputs.length === 1 ? def.outputs[0] : undefined);
        if (output?.type !== "number") errors.push({code:"INVALID_ALLOCATION_INPUT", edgeId:edge.id, message:"Select a numeric indicator output for position sizing."});
      }
      if (handle && !(handle === "out" && def.outputs.length === 1) && !def.outputs.some(o=>o.name===handle)) errors.push({code:"INVALID_OUTPUT",nodeId:node.id,edgeId:edge.id,message:`Indicator ${def.name} has no output ${handle}`});
    }
  }

  // 3. Required nodes (SPEC §7.3)
  const hasOpenPosition = nodes.some((n) => n.type === "open_position");
  const hasClosePosition = nodes.some((n) => n.type === "close_position");
  const hasSetRisk = nodes.some((n) => n.type === "set_risk");

  if (!hasOpenPosition) {
    errors.push({
      code: "MISSING_OPEN_POSITION",
      message: "Graph must contain at least one open_position node",
    });
  }
  if (!hasClosePosition && !hasSetRisk && nodes.some(n => n.type === "open_position" && !n.data.stagedExit)) {
    errors.push({
      code: "MISSING_EXIT",
      message: "Graph must contain at least one close_position or set_risk node",
    });
  }

  for (const n of nodes) {
    if (n.type !== "open_position") continue;
    if (n.data.qtyType === "stopRisk" && !n.data.stagedExit && !nodes.some(node => node.type === "set_risk" && (node.data.slPct ?? 0) > 0)) {
      errors.push({code:"MISSING_SIZING_STOP",nodeId:n.id,message:"Specify a price stop to size the position by loss budget."});
    }
    const allocations = edges.filter(e => e.target === n.id && e.targetHandle === "allocation");
    if (allocations.length !== (n.data.allocationUnit ? 1 : 0) ||
        allocations.some(e => !["indicator", "rsi"].includes(nodeMap.get(e.source)?.type ?? ""))) {
      errors.push({ code: "INVALID_ALLOCATION_INPUT", nodeId: n.id, message: "Indicator sizing requires one numeric indicator output." });
    }
    if (!n.data.stagedExit) continue;
    for (const port of ["trigger", "stop", "first", "final"]) {
      if (edges.filter(e => e.target === n.id && e.targetHandle === port).length !== 1)
        errors.push({ code: "STAGED_EXIT_INPUT", nodeId: n.id, message: `Expected one ${port} input on ${n.id}` });
    }
  }

  // 4. Edge references valid
  for (const edge of edges) {
    if (!nodeMap.has(edge.source)) {
      errors.push({
        code: "INVALID_EDGE_SOURCE",
        message: `Edge "${edge.id}" references non-existent source "${edge.source}"`,
        edgeId: edge.id,
      });
    }
    if (!nodeMap.has(edge.target)) {
      errors.push({
        code: "INVALID_EDGE_TARGET",
        message: `Edge "${edge.id}" references non-existent target "${edge.target}"`,
        edgeId: edge.id,
      });
    }
  }

  // 5. DAG — no cycles
  if (detectCycle(nodes, edges)) {
    errors.push({
      code: "CYCLE_DETECTED",
      message: "Graph contains a cycle; only DAGs are allowed",
    });
  }

  // 6. Connection patterns (SPEC §7.4)
  // Source-only nodes (price, volume, constant) must not have incoming edges.
  // RSI also has no graph inputs in MVP — it reads candle data directly.
  const sourceOnlyTypes: NodeType[] = [...DATA_NODE_TYPES];
  for (const edge of edges) {
    const target = nodeMap.get(edge.target);
    if (target && sourceOnlyTypes.includes(target.type as NodeType)) {
      errors.push({
        code: "INVALID_CONNECTION",
        message: `Node "${target.id}" (${target.type}) must not have incoming edges`,
        edgeId: edge.id,
      });
    }
  }

  return { valid: errors.length === 0, errors };
}

// ---------------------------------------------------------------------------
// Cycle detection — DFS with recursion stack
// ---------------------------------------------------------------------------

function detectCycle(nodes: StrategyNode[], edges: StrategyEdge[]): boolean {
  const adj = new Map<string, string[]>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    adj.get(e.source)?.push(e.target);
  }

  const visited = new Set<string>();
  const inStack = new Set<string>();

  function dfs(id: string): boolean {
    visited.add(id);
    inStack.add(id);
    for (const nb of adj.get(id) ?? []) {
      if (!visited.has(nb)) {
        if (dfs(nb)) return true;
      } else if (inStack.has(nb)) {
        return true;
      }
    }
    inStack.delete(id);
    return false;
  }

  for (const n of nodes) {
    if (!visited.has(n.id) && dfs(n.id)) return true;
  }
  return false;
}
