/**
 * The indicator parameters a backtest ran with, by graph node id. Stored in
 * the run log so the workspace can tell, even after a reload, which strategy
 * indicators were edited since the last backtest.
 */
export type IndicatorSnapshot = Record<string, Record<string, number | string>>;

type NodeLike = { id: string; type?: string; data?: unknown };

export function indicatorSnapshot(nodes: readonly NodeLike[] | null | undefined): IndicatorSnapshot {
  const out: IndicatorSnapshot = {};
  for (const n of nodes ?? []) {
    const d = (n.data ?? {}) as { params?: Record<string, number | string>; period?: number };
    if (n.type === "indicator") out[n.id] = { ...(d.params ?? {}) };
    else if (n.type === "rsi") out[n.id] = { period: Number(d.period ?? 14) };
  }
  return out;
}

/** Whether a node's current parameters differ from the ones it was backtested with. */
export function changedSinceRun(snapshot: IndicatorSnapshot | null | undefined, nodeId: string, params: Record<string, number | string>): boolean | null {
  if (!snapshot) return null;
  const ran = snapshot[nodeId];
  if (!ran) return true;
  return Object.keys({ ...ran, ...params }).some((k) => String(ran[k] ?? "") !== String(params[k] ?? ""));
}
