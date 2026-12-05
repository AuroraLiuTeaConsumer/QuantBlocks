/**
 * Where a saved custom indicator is used, and renaming it everywhere.
 *
 * Strategies keep their own copy of each custom indicator (in
 * `customIndicators`, on graph nodes as `customDefinition`, and inside
 * cross-market parameters). The copies are matched by id, which never
 * changes, so a rename only touches names and a library delete never breaks
 * a strategy: it keeps running on its copy.
 */

type Json = unknown;

export type StrategyIndicatorFields = {
  customIndicators?: Json;
  nodes?: Json;
  params?: Json;
  pythonCode?: string | null;
};

const isObj = (v: Json): v is Record<string, Json> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A stored copy of the definition: the full shape, not just any object with that id. */
const isDefinitionCopy = (v: Record<string, Json>, id: string) =>
  v.id === id && typeof v.name === "string" && typeof v.code === "string" && Array.isArray(v.outputs);

const isNodeData = (v: Record<string, Json>, id: string) => v.indicatorId === `custom:${id}`;

function walk(v: Json, visit: (o: Record<string, Json>) => Record<string, Json> | void): Json {
  if (Array.isArray(v)) {
    let changed = false;
    const out = v.map((x) => { const y = walk(x, visit); if (y !== x) changed = true; return y; });
    return changed ? out : v;
  }
  if (!isObj(v)) return v;
  let changed = false;
  const next: Record<string, Json> = {};
  for (const [k, x] of Object.entries(v)) {
    const y = walk(x, visit);
    if (y !== x) changed = true;
    next[k] = y;
  }
  const base = changed ? next : v;
  return visit(base) ?? base;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a strategy uses the indicator: a stored copy, a graph node, or `indicator("id", …)` in Python. */
export function usesCustomIndicator(s: StrategyIndicatorFields, id: string): boolean {
  let found = false;
  const see = (o: Record<string, Json>) => { if (isDefinitionCopy(o, id) || isNodeData(o, id)) found = true; };
  walk(s.customIndicators, see);
  walk(s.nodes, see);
  walk(s.params, see);
  if (!found && s.pythonCode) found = new RegExp(`indicator\\(\\s*["']${escapeRe(id)}["']`).test(s.pythonCode);
  return found;
}

/**
 * The strategy's fields with the indicator renamed, or null when nothing
 * changes. A node's own label follows only while it still shows the old
 * name, so a name someone gave that node in the strategy is kept.
 */
export function renameCustomIndicator(
  s: StrategyIndicatorFields, id: string, oldName: string, newName: string,
): { customIndicators?: Json; nodes?: Json; params?: Json } | null {
  const rename = (o: Record<string, Json>) => {
    if (isDefinitionCopy(o, id) && o.name !== newName) return { ...o, name: newName };
    if (isNodeData(o, id) && typeof o.indicatorName === "string" && o.indicatorName.trim() === oldName.trim() && o.indicatorName !== newName)
      return { ...o, indicatorName: newName };
  };
  const out: { customIndicators?: Json; nodes?: Json; params?: Json } = {};
  for (const key of ["customIndicators", "nodes", "params"] as const) {
    const before = s[key];
    if (before === undefined || before === null) continue;
    const after = walk(before, rename);
    if (after !== before) out[key] = after;
  }
  return Object.keys(out).length ? out : null;
}
