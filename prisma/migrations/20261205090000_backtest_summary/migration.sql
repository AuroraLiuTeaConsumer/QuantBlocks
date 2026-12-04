-- AlterTable
ALTER TABLE "BacktestRun" ADD COLUMN "summary" JSONB;

-- CreateIndex
CREATE INDEX "BacktestRun_strategyId_status_createdAt_idx" ON "BacktestRun"("strategyId", "status", "createdAt");
