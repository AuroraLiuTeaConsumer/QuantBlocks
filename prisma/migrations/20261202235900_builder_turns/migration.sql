CREATE TABLE "BuilderTurn" (
  "id" TEXT PRIMARY KEY,
  "strategyId" TEXT NOT NULL REFERENCES "Strategy"("id") ON DELETE CASCADE,
  "requestKey" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "reply" TEXT,
  "state" JSONB NOT NULL DEFAULT '{}',
  "error" TEXT,
  "done" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("strategyId", "requestKey")
);
CREATE INDEX "BuilderTurn_strategyId_createdAt_idx" ON "BuilderTurn" ("strategyId", "createdAt");
