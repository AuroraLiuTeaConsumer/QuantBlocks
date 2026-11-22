-- AlterTable: let a strategy be a cross-market (cross-sectional) portfolio
-- strategy instead of a single-instrument graph or Python script.
--
-- language = 'cross_market' runs a code-defined portfolio strategy, named by
-- crossMarketKind, over the universe described by `universe`, with `params`
-- holding its settings. Existing rows keep language = 'graph' and leave all
-- three columns null, so nothing changes for them.
ALTER TABLE "Strategy" ADD COLUMN "crossMarketKind" TEXT;
ALTER TABLE "Strategy" ADD COLUMN "params" JSONB;
ALTER TABLE "Strategy" ADD COLUMN "universe" JSONB;
