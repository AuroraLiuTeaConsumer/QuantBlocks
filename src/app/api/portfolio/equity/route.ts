/**
 * GET /api/portfolio/equity?window=7D
 *
 * Returns a sampled equity time-series summed across all active/stopped
 * paper sessions, suitable for the portfolio area chart.
 *
 * Query params:
 *   window — "24H" | "7D" | "30D" | "All"  (default: "7D")
 *
 * Response:
 *   { window: string, points: number[], asOf: string }
 *   `points` is an array of N values, where N = WINDOWS[window].
 *   Each value is the total portfolio equity at that sampled timestamp.
 */

import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

// Number of sample buckets for each window
const WINDOWS = { "24H": 48, "7D": 168, "30D": 180, All: 90 } as const;
type Window = keyof typeof WINDOWS;

function windowStart(w: Window): Date {
  const now = Date.now();
  if (w === "24H") return new Date(now - 24 * 3_600_000);
  if (w === "7D") return new Date(now - 7 * 86_400_000);
  if (w === "30D") return new Date(now - 30 * 86_400_000);
  return new Date(0); // "All" — from epoch
}

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("window") ?? "7D";
  const window = (raw in WINDOWS ? raw : "7D") as Window;
  const N = WINDOWS[window];
  const start = windowStart(window);
  const now = new Date();
  const asOf = now.toISOString();

  // Declare `sessions` outside try so the catch block can reference it for
  // a best-effort fallback when only the trades query fails.
  let sessions: Array<{
    id: string;
    equity: number;
    engineState: unknown;
    startedAt: Date | null;
  }> = [];

  try {
    sessions = await prisma.paperSession.findMany({
      where: { status: { in: ["running", "stopped"] }, mode: { not: "live-shadow" } },
      select: { id: true, equity: true, engineState: true, startedAt: true },
    });

    if (sessions.length === 0) {
      return NextResponse.json({ window, points: Array<number>(N).fill(0), hasHistory: false, asOf });
    }

    const sessionIds = sessions.map((s) => s.id);
    const trades = await prisma.paperTrade.findMany({
      where: { sessionId: { in: sessionIds }, exitTime: { not: null } },
      orderBy: { exitTime: "asc" },
      select: { sessionId: true, pnl: true, exitTime: true },
    });

    // Build a per-session step function: ordered list of { time, equity } points.
    // Point 0 is always the session start at initialEquity; each closed trade
    // is a step forward in time.
    const sessionSteps = new Map<string, Array<{ time: number; equity: number }>>();
    for (const s of sessions) {
      const initial =
        ((s.engineState as Record<string, unknown> | null)?.initialEquity as
          | number
          | undefined) ?? 10_000;
      const steps: Array<{ time: number; equity: number }> = [
        {
          time: (s.startedAt ?? new Date(0)).getTime(),
          equity: initial,
        },
      ];
      let running = initial;
      for (const t of trades.filter((t) => t.sessionId === s.id)) {
        running += Number(t.pnl);
        steps.push({ time: t.exitTime!.getTime(), equity: running });
      }
      sessionSteps.set(s.id, steps);
    }

    // Sample N evenly-spaced buckets across [start, now] and sum all sessions.
    const startMs = start.getTime();
    const nowMs = now.getTime();
    const points = Array.from({ length: N }, (_, i) => {
      const t = startMs + (nowMs - startMs) * (i / (N - 1));
      let total = 0;
      for (const [, steps] of sessionSteps) {
        // Latest step at or before t — walk forward until we overshoot.
        let eq = steps[0]?.equity ?? 0;
        for (const step of steps) {
          if (step.time <= t) eq = step.equity;
          else break;
        }
        total += eq;
      }
      return total;
    });

    return NextResponse.json({ window, points, asOf, from: start.toISOString() });
  } catch (e) {
    console.error("[GET /api/portfolio/equity]", e);
    // Best-effort fallback: sum last-known equity from sessions already fetched.
    const fallback = sessions.reduce(
      (sum, sess) => sum + ((sess.equity as number) ?? 0),
      0,
    );
    return NextResponse.json({
      window,
      points: Array<number>(N).fill(fallback),
      historyAvailable: false,
      asOf,
    });
  }
}
