-- Several AI chats per strategy, and images on chat messages.

CREATE TABLE "BuilderConversation" (
    "id" TEXT NOT NULL,
    "strategyId" TEXT NOT NULL,
    "title" TEXT NOT NULL DEFAULT 'New chat',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "BuilderConversation_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "BuilderConversation_strategyId_updatedAt_idx" ON "BuilderConversation"("strategyId", "updatedAt");
ALTER TABLE "BuilderConversation" ADD CONSTRAINT "BuilderConversation_strategyId_fkey" FOREIGN KEY ("strategyId") REFERENCES "Strategy"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BuilderTurn" ADD COLUMN "conversationId" TEXT, ADD COLUMN "attachments" JSONB;

-- Existing history becomes each strategy's first chat.
INSERT INTO "BuilderConversation" ("id", "strategyId", "title", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, "strategyId", 'Chat', MIN("createdAt"), MAX("createdAt")
FROM "BuilderTurn" GROUP BY "strategyId";
UPDATE "BuilderTurn" t SET "conversationId" = c."id" FROM "BuilderConversation" c WHERE c."strategyId" = t."strategyId";

ALTER TABLE "BuilderTurn" ALTER COLUMN "conversationId" SET NOT NULL;
CREATE INDEX "BuilderTurn_conversationId_createdAt_idx" ON "BuilderTurn"("conversationId", "createdAt");
ALTER TABLE "BuilderTurn" ADD CONSTRAINT "BuilderTurn_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "BuilderConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
