/**
 * Which backtest the workspace shows when it opens.
 *
 * The latest completed run, by when it was started, is the result. A newer
 * run that is still going is resumed (polled) rather than ignored, and a newer
 * one that failed is reported, so an older result is never shown as if it
 * were the latest one without saying so.
 */
export type RunRow = { id: string; status: string; createdAt: Date };

export type RestorePlan<T extends RunRow> = {
  /** The result to show. */
  completed: T | null;
  /** A newer run still queued or running: poll it. */
  inFlight: T | null;
  /** The newest run, when it is newer than `completed` and failed. */
  failed: T | null;
};

const unfinished = (s: string) => s === "queued" || s === "running";

export function restorePlan<T extends RunRow>(runs: T[]): RestorePlan<T> {
  const sorted = [...runs].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const completed = sorted.find((r) => r.status === "completed") ?? null;
  const newer = completed ? sorted.filter((r) => r.createdAt > completed.createdAt) : sorted;
  const inFlight = newer.find((r) => unfinished(r.status)) ?? null;
  const failed = !inFlight && newer[0]?.status === "failed" ? newer[0] : null;
  return { completed, inFlight, failed };
}
