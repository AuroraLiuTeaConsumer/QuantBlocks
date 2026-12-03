CREATE TABLE "LiveAccount" (
  "id" TEXT PRIMARY KEY,
  "label" TEXT NOT NULL,
  "venue" TEXT NOT NULL,
  "network" TEXT NOT NULL,
  "publicId" TEXT NOT NULL,
  "credentials" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);

CREATE TABLE "LiveSession" (
  "id" TEXT PRIMARY KEY,
  "strategyId" TEXT NOT NULL REFERENCES "Strategy"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "accountId" TEXT NOT NULL REFERENCES "LiveAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "shadowSessionId" TEXT NOT NULL UNIQUE,
  "instrument" TEXT NOT NULL,
  "timeframe" TEXT NOT NULL,
  "venueSymbol" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'warming',
  "requestedAction" TEXT,
  "haltReason" TEXT,
  "qtyMultiplier" DOUBLE PRECISION NOT NULL DEFAULT 1,
  "allocationUsd" DOUBLE PRECISION NOT NULL,
  "maxNotionalUsd" DOUBLE PRECISION NOT NULL,
  "maxLeverage" DOUBLE PRECISION NOT NULL,
  "maxDailyLossPct" DOUBLE PRECISION NOT NULL,
  "hardStopPct" DOUBLE PRECISION,
  "maxSlippageBps" INTEGER NOT NULL DEFAULT 50,
  "maxOrdersPerMinute" INTEGER NOT NULL DEFAULT 6,
  "armedAt" TIMESTAMP(3) NOT NULL,
  "expectedQty" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "lastQty" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "lastEntryPrice" DOUBLE PRECISION,
  "lastMark" DOUBLE PRECISION,
  "lastEquity" DOUBLE PRECISION,
  "dayKey" TEXT,
  "dayStartEquity" DOUBLE PRECISION,
  "lastCycleAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "LiveSession_status_idx" ON "LiveSession" ("status");
CREATE INDEX "LiveSession_strategyId_idx" ON "LiveSession" ("strategyId");
-- Two active sessions on one account and symbol would trade against each
-- other. Prisma cannot express a partial index, so it lives only here.
CREATE UNIQUE INDEX "LiveSession_one_active_per_symbol"
  ON "LiveSession" ("accountId", "venueSymbol") WHERE "status" <> 'stopped';

CREATE TABLE "LiveOrder" (
  "id" TEXT PRIMARY KEY,
  "sessionId" TEXT NOT NULL REFERENCES "LiveSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "clientOrderId" TEXT NOT NULL UNIQUE,
  "exchangeOrderId" TEXT,
  "kind" TEXT NOT NULL,
  "side" TEXT NOT NULL,
  "qty" DOUBLE PRECISION NOT NULL,
  "reduceOnly" BOOLEAN NOT NULL DEFAULT false,
  "limitPrice" DOUBLE PRECISION,
  "triggerPrice" DOUBLE PRECISION,
  "refPrice" DOUBLE PRECISION,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "filledQty" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "avgPrice" DOUBLE PRECISION,
  "accounted" BOOLEAN NOT NULL DEFAULT false,
  "error" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX "LiveOrder_sessionId_createdAt_idx" ON "LiveOrder" ("sessionId", "createdAt");
CREATE INDEX "LiveOrder_sessionId_status_idx" ON "LiveOrder" ("sessionId", "status");

CREATE TABLE "LiveEvent" (
  "id" TEXT PRIMARY KEY,
  "sessionId" TEXT NOT NULL REFERENCES "LiveSession"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "level" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "message" TEXT NOT NULL,
  "data" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "LiveEvent_sessionId_createdAt_idx" ON "LiveEvent" ("sessionId", "createdAt");
