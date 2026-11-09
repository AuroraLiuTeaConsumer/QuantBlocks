-- AlterTable: allow a strategy to be authored as Python instead of a node graph.
-- "graph" keeps every existing row on the current behaviour; "python" runs
-- pythonCode to produce per-bar signals that feed the same backtest pipeline.
ALTER TABLE "Strategy" ADD COLUMN "language" TEXT NOT NULL DEFAULT 'graph';
ALTER TABLE "Strategy" ADD COLUMN "pythonCode" TEXT;
