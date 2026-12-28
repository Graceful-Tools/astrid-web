-- ADEV-1377: one approved service may answer Messages for a dedicated deployment. Additive:
-- nullable or defaulted columns and two indexes, unused while ASTRID_MESSAGES_SERVICE_BINDING is unset.
ALTER TABLE "RuntimeBinding" ADD COLUMN "answersMessages" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "messagesSeenAt" TIMESTAMP(3);

ALTER TABLE "ChatComputerRequest" ADD COLUMN "forService" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "serviceBindingId" TEXT,
ADD COLUMN "claimedAt" TIMESTAMP(3),
ADD COLUMN "accessTokenHash" TEXT;

CREATE UNIQUE INDEX "ChatComputerRequest_accessTokenHash_key" ON "ChatComputerRequest"("accessTokenHash");
CREATE INDEX "ChatComputerRequest_forService_answeredAt_createdAt_idx" ON "ChatComputerRequest"("forService", "answeredAt", "createdAt");
