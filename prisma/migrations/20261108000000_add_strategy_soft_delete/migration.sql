-- AlterTable: soft-delete marker for Strategy.
-- Null = live. Non-null = in the trash: hidden from the app, restorable,
-- and only removed for good by an explicit purge. Related BacktestRun and
-- PaperSession rows are deliberately left alone so a restore is complete.
ALTER TABLE "Strategy" ADD COLUMN "deletedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "Strategy_deletedAt_idx" ON "Strategy"("deletedAt");
