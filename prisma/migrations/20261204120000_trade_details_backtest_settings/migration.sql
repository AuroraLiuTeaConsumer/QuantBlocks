-- AlterTable
ALTER TABLE "Strategy" ADD COLUMN "backtestSettings" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "Trade" ADD COLUMN "details" JSONB;
