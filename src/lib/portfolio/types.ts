/**
 * Canonical UI types for the Portfolio layer.
 *
 * EnrichedStrategy is the single shape consumed by every portfolio
 * component (StratTable, portfolio home, strategies list). It is
 * produced by src/lib/portfolio/enrich.ts, which sources raw rows
 * from Prisma and collapses sessions + backtests into a flat object
 * ready for display — no further transformation needed in components.
 */

export type StrategyStatus = "launched" | "testing" | "draft";
export type MetricSource = "paper" | "backtest" | null;

export type EnrichedStrategy = {
  id: string;
  name: string;
  description: string | null;
  instrument: string;
  timeframe: string;
  /**
   * How the strategy is authored: "graph", "python" or "cross_market". The
   * list needs it because a cross-market strategy opens on its own page and
   * has no single instrument to label.
   */
  language: string;
  /**
   * One-line universe description for a cross-market strategy, shown where
   * other strategies show their instrument. Null for the rest.
   */
  universeLabel: string | null;
  /** Number of graph nodes in the strategy flow. */
  nodes: number;
  createdAt: string;
  updatedAt: string;
  /** ISO timestamp when the strategy was moved to the trash; null when live. */
  deletedAt: string | null;
  status: StrategyStatus;
  /** Where the metrics were sourced from (paper session or backtest run). */
  source: MetricSource;
  /** ID of the currently active running paper session, or null. */
  activeSessionId: string | null;
  /** Capital initially allocated to the session (launched only). */
  allocated: number | null;
  /** Current equity of the session (launched only). */
  equity: number | null;
  /** Absolute P&L: equity − allocated (launched only). */
  pnlAbs: number | null;
  /** Return on capital, in percent (launched only). */
  roi: number | null;
  /**
   * Estimated return (testing/backtest or stopped-session paper trading).
   * Null for launched strategies (use pnlAbs/roi instead).
   */
  estReturn: number | null;
  /** Win rate as an integer percentage (0–100, converted from the 0–1 fraction). */
  winRate: number;
  /** Maximum drawdown in percent (e.g. 4.2 = 4.2%). */
  maxDd: number;
  sharpe: number | null;
  trades: number | null;
  /** Equity spark series — ≤24 points. Empty array when insufficient data. */
  spark: number[];
  /**
   * In-sample vs out-of-sample Sharpe from the latest completed backtest, with
   * the overfit verdict the workspace shows. Null when no backtest exists.
   */
  oos: {
    isSharpe: number | null;
    oosSharpe: number | null;
    level: "ok" | "decay" | "warn" | "fail" | "neutral";
    stat: string;
  } | null;
};
