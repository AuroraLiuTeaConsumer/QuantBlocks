import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
import { restorePlan } from "@/lib/backtest/latest-run";
import { isInterrupted, testRegistry } from "@/lib/backtest/in-flight";

const at = (m: number) => new Date(Date.UTC(2026, 11, 5, 10, m));
const run = (id: string, status: string, m: number) => ({ id, status, createdAt: at(m) });

describe("which backtest the workspace restores", () => {
  it("shows the latest completed run (range B after range A)", () => {
    const plan = restorePlan([run("A", "completed", 1), run("B", "completed", 2)]);
    expect(plan).toEqual({ completed: run("B", "completed", 2), inFlight: null, failed: null });
  });

  it("resumes a newer run that is still going instead of passing A off as latest", () => {
    const plan = restorePlan([run("A", "completed", 1), run("B", "running", 2)]);
    expect(plan.completed?.id).toBe("A");
    expect(plan.inFlight?.id).toBe("B");
    expect(plan.failed).toBeNull();
  });

  it("reports a newer failed run next to the older result", () => {
    const plan = restorePlan([run("B", "failed", 2), run("A", "completed", 1)]);
    expect(plan.completed?.id).toBe("A");
    expect(plan.failed?.id).toBe("B");
  });

  it("ignores failures older than the shown result", () => {
    expect(restorePlan([run("X", "failed", 0), run("A", "completed", 1)]).failed).toBeNull();
  });

  it("treats an unfinished run from before a restart as interrupted", () => {
    const boot = at(5).getTime();
    expect(isInterrupted(run("B", "running", 2), testRegistry(boot))).toBe(true);
    expect(isInterrupted(run("B", "queued", 2), testRegistry(boot))).toBe(true);
    // Still being worked on by this process (a retry of an older row).
    expect(isInterrupted(run("B", "running", 2), testRegistry(boot, ["B"]))).toBe(false);
    // Started by this process: still going.
    expect(isInterrupted(run("C", "running", 6), testRegistry(boot))).toBe(false);
    expect(isInterrupted(run("A", "completed", 2), testRegistry(boot))).toBe(false);
  });
});
