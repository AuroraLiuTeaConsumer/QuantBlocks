/**
 * In-sample vs out-of-sample comparison and the overfit verdict shown in the
 * workspace. Inputs are the per-segment metrics the backtest routes write to
 * `log.split` (see lib/backtest/split.ts): each segment is an independent run
 * starting flat with the full capital, so the two columns compare directly.
 */

import { isNum, fmtPct, fmtNum, fmtInt } from "@/lib/format";

export type SegmentLike = {
  startTime: string;
  endTime: string;
  barCount: number;
  tradeCount?: number;
  metrics: Record<string, unknown> | null;
};
export type SplitLike = {
  trainFraction: number;
  splitTime: string;
  train: SegmentLike;
  test: SegmentLike;
};

export type VerdictLevel = "ok" | "decay" | "warn" | "fail" | "neutral";
export type Verdict = {
  level: VerdictLevel;
  short: string;
  /** Very short form for the stat bar. */
  stat: string;
  title: string;
  body: string;
  drop: number | null;
};

const DAY_MS = 86_400_000;

function days(seg: SegmentLike) {
  const d = (new Date(seg.endTime).getTime() - new Date(seg.startTime).getTime()) / DAY_MS;
  return Number.isFinite(d) && d > 0 ? d : null;
}

/** Annualised return from a segment's total return, so 70% and 30% windows compare. */
export function annualised(seg: SegmentLike): number | null {
  const r = seg.metrics?.totalReturnPct;
  const d = days(seg);
  if (!isNum(r) || d == null || d < 20) return null;
  const g = 1 + r / 100;
  if (g <= 0) return -100;
  return (Math.pow(g, 365 / d) - 1) * 100;
}

function trades(seg: SegmentLike): number | null {
  const n = seg.metrics?.numberOfTrades ?? seg.tradeCount;
  return isNum(n) ? n : null;
}

export function verdictFor(split: SplitLike | null, unavailable?: string | null): Verdict {
  if (!split) {
    return {
      level: "neutral",
      short: "No out-of-sample split",
      stat: "No OOS split",
      title: "No out-of-sample segment",
      body: unavailable ?? "The run was too short to hold back an out-of-sample segment. Use a longer backtest period.",
      drop: null,
    };
  }
  const s1 = split.train.metrics?.sharpe;
  const s2 = split.test.metrics?.sharpe;
  const testTrades = trades(split.test);
  if (testTrades != null && testTrades < 5) {
    return {
      level: "neutral",
      short: "Too few out-of-sample trades",
      stat: "Too few OOS trades",
      title: `Only ${testTrades} trade${testTrades === 1 ? "" : "s"} out-of-sample`,
      body: "That is not enough evidence to judge overfitting. Extend the backtest period or hold out less data.",
      drop: null,
    };
  }
  if (!isNum(s1) || !isNum(s2)) {
    return { level: "neutral", short: "Not enough data", stat: "Not enough data", title: "Sharpe unavailable", body: "One of the segments has no Sharpe ratio.", drop: null };
  }
  if (s1 <= 0) {
    return {
      level: "neutral",
      short: "No in-sample edge",
      stat: "No IS edge",
      title: "No edge in-sample",
      body: "The in-sample Sharpe is not positive, so there is no fitted edge to test out-of-sample.",
      drop: null,
    };
  }
  if (s2 <= 0) {
    return {
      level: "fail",
      short: "Fails out-of-sample",
      stat: "Fails OOS",
      title: "Fails out-of-sample · Sharpe turns negative",
      body: "The edge found in-sample does not survive on unseen data. Do not paper trade this as is.",
      drop: null,
    };
  }
  const drop = (s1 - s2) / s1;
  const pct = Math.round(drop * 100);
  if (drop >= 0.5) {
    return {
      level: "warn",
      short: `Likely overfit · OOS Sharpe −${pct}%`,
      stat: `OOS −${pct}%`,
      title: `Likely overfit · out-of-sample Sharpe is ${pct}% below in-sample`,
      body: "Re-test with fewer tuned parameters or a longer period before trusting paper or live results.",
      drop,
    };
  }
  if (drop >= 0.25) {
    return {
      level: "decay",
      short: `Some decay · OOS Sharpe −${pct}%`,
      stat: `OOS −${pct}%`,
      title: `Out-of-sample Sharpe is ${pct}% below in-sample`,
      body: "Some decay is normal. Keep an eye on it in paper trading.",
      drop,
    };
  }
  return {
    level: "ok",
    short: "Holds out-of-sample",
    stat: "Holds OOS",
    title: "Holds up out-of-sample",
    body: "Out-of-sample Sharpe is close to or above in-sample. This is still one split: confirm it in paper trading.",
    drop,
  };
}

export const VERDICT_STYLE: Record<VerdictLevel, { bg: string; fg: string; icon: string }> = {
  ok: { bg: "var(--green-bg)", fg: "var(--green)", icon: "✓" },
  decay: { bg: "var(--sage-bg)", fg: "var(--sage-ink)", icon: "◐" },
  warn: { bg: "var(--sage-bg)", fg: "var(--sage-ink)", icon: "⚠" },
  fail: { bg: "var(--red-bg)", fg: "var(--red-ink)", icon: "✕" },
  neutral: { bg: "var(--surface-2)", fg: "var(--text-2)", icon: "–" },
};

export type CompareRow = {
  key: string;
  label: string;
  tip: string;
  is: string;
  oos: string;
  change: string;
  tone: "worse" | "better" | "same";
};

function relChange(a: number, b: number, higherBetter: boolean): { text: string; tone: CompareRow["tone"] } {
  if (a === b) return { text: "0%", tone: "same" };
  if (Math.sign(a) !== Math.sign(b) && a !== 0 && b !== 0) {
    const better = higherBetter ? b > a : b < a;
    return { text: "flips", tone: better ? "better" : "worse" };
  }
  if (a === 0) return { text: "—", tone: "same" };
  const pct = ((b - a) / Math.abs(a)) * 100;
  const better = higherBetter ? b > a : b < a;
  return {
    text: `${pct > 0 ? "+" : "−"}${Math.abs(Math.round(pct))}%`,
    tone: Math.abs(pct) < 3 ? "same" : better ? "better" : "worse",
  };
}

function ptsChange(a: number, b: number, higherBetter: boolean): { text: string; tone: CompareRow["tone"] } {
  const d = b - a;
  if (Math.abs(d) < 0.05) return { text: "≈", tone: "same" };
  const better = higherBetter ? d > 0 : d < 0;
  return { text: `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(1)} pts`, tone: better ? "better" : "worse" };
}

export function compareRows(split: SplitLike): CompareRow[] {
  const a = split.train.metrics ?? {};
  const b = split.test.metrics ?? {};
  const rows: CompareRow[] = [];
  const annA = annualised(split.train);
  const annB = annualised(split.test);
  if (annA != null && annB != null) {
    const c = relChange(annA, annB, true);
    rows.push({ key: "ann", label: "Return (ann.)", tip: "Annualised so both windows compare", is: fmtPct(annA, 1), oos: fmtPct(annB, 1), change: c.text, tone: c.tone });
  } else if (isNum(a.totalReturnPct) && isNum(b.totalReturnPct)) {
    const c = relChange(a.totalReturnPct, b.totalReturnPct, true);
    rows.push({ key: "ret", label: "Return", tip: "Total return of each segment", is: fmtPct(a.totalReturnPct), oos: fmtPct(b.totalReturnPct), change: c.text, tone: c.tone });
  }
  if (isNum(a.sharpe) && isNum(b.sharpe)) {
    const c = relChange(a.sharpe, b.sharpe, true);
    rows.push({ key: "sharpe", label: "Sharpe", tip: "Annualised", is: fmtNum(a.sharpe), oos: fmtNum(b.sharpe), change: c.text, tone: c.tone });
  }
  if (isNum(a.maxDrawdownPct) && isNum(b.maxDrawdownPct)) {
    const c = ptsChange(Math.abs(a.maxDrawdownPct), Math.abs(b.maxDrawdownPct), false);
    rows.push({
      key: "dd", label: "Max drawdown", tip: "Peak to trough",
      is: fmtPct(-Math.abs(a.maxDrawdownPct), 1), oos: fmtPct(-Math.abs(b.maxDrawdownPct), 1),
      change: c.text, tone: c.tone,
    });
  }
  if (isNum(a.winRate) && isNum(b.winRate)) {
    const wa = a.winRate <= 1 ? a.winRate * 100 : a.winRate;
    const wb = b.winRate <= 1 ? b.winRate * 100 : b.winRate;
    const c = ptsChange(wa, wb, true);
    rows.push({ key: "win", label: "Win rate", tip: "Closed trades", is: `${wa.toFixed(0)}%`, oos: `${wb.toFixed(0)}%`, change: c.text, tone: c.tone });
  }
  if (a.profitFactor !== undefined && b.profitFactor !== undefined) {
    const pa = a.profitFactor;
    const pb = b.profitFactor;
    const fmt = (v: unknown) => (v === null ? "∞" : fmtNum(v));
    const c = isNum(pa) && isNum(pb) ? relChange(pa, pb, true) : { text: "—", tone: "same" as const };
    rows.push({ key: "pf", label: "Profit factor", tip: "Gross profit / gross loss", is: fmt(pa), oos: fmt(pb), change: c.text, tone: c.tone });
  }
  const ta = trades(split.train);
  const tb = trades(split.test);
  const da = days(split.train);
  const db = days(split.test);
  if (ta != null && tb != null && da != null && db != null) {
    const ma = (ta / da) * 30.4;
    const mb = (tb / db) * 30.4;
    const c = relChange(ma, mb, true);
    rows.push({
      key: "freq", label: "Trades / month", tip: `${fmtInt(ta)} in-sample, ${fmtInt(tb)} out-of-sample`,
      is: ma.toFixed(1), oos: mb.toFixed(1), change: c.text, tone: "same",
    });
  }
  return rows;
}

/**
 * In-sample / out-of-sample segments carved out of ONE continuous run's equity
 * curve (used for multi-market portfolios, whose engine does not re-run each
 * segment). Each segment's return, Sharpe and drawdown come from its own bars;
 * `events` (e.g. rebalance times) give a per-segment activity count.
 */
export function splitFromEquity(
  equity: Array<{ time: string; equity: number }>,
  trainFraction: number,
  events: string[] = [],
): SplitLike | null {
  const pts = equity
    .map((p) => ({ t: new Date(p.time).getTime(), v: p.equity }))
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.v) && p.v > 0)
    .sort((a, b) => a.t - b.t);
  if (pts.length < 60) return null;
  const cut = Math.floor(pts.length * trainFraction);
  if (cut < 30 || pts.length - cut < 30) return null;
  const stepMs = (pts[pts.length - 1].t - pts[0].t) / (pts.length - 1);
  const perYear = stepMs > 0 ? (365 * DAY_MS) / stepMs : 365;
  const seg = (a: number, b: number): SegmentLike => {
    const xs = pts.slice(a, b);
    const rets: number[] = [];
    for (let i = 1; i < xs.length; i++) rets.push(xs[i].v / xs[i - 1].v - 1);
    const mean = rets.reduce((s, r) => s + r, 0) / Math.max(1, rets.length);
    const sd = Math.sqrt(rets.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, rets.length - 1));
    let peak = xs[0].v;
    let mdd = 0;
    for (const p of xs) {
      peak = Math.max(peak, p.v);
      mdd = Math.max(mdd, (peak - p.v) / peak);
    }
    const t0 = xs[0].t;
    const t1 = xs[xs.length - 1].t;
    const n = events.filter((e) => {
      const t = new Date(e).getTime();
      return t >= t0 && t <= t1;
    }).length;
    return {
      startTime: new Date(t0).toISOString(),
      endTime: new Date(t1).toISOString(),
      barCount: xs.length,
      tradeCount: n,
      metrics: {
        totalReturnPct: (xs[xs.length - 1].v / xs[0].v - 1) * 100,
        sharpe: sd > 0 ? (mean / sd) * Math.sqrt(perYear) : 0,
        maxDrawdownPct: mdd * 100,
        numberOfTrades: n,
      },
    };
  };
  return {
    trainFraction: cut / pts.length,
    splitTime: new Date(pts[cut].t).toISOString(),
    train: seg(0, cut + 1),
    test: seg(cut, pts.length),
  };
}
