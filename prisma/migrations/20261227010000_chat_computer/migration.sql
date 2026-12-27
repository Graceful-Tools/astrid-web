-- ADEV-1284: messages the sender's own computer answers. Additive: two new tables and one flag row.
CREATE TABLE "ChatComputer" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "computerId" TEXT NOT NULL,
    "name" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatComputer_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "ChatComputerRequest" (
    "messageId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "computerId" TEXT,
    "claimToken" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "answeredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ChatComputerRequest_pkey" PRIMARY KEY ("messageId")
);

CREATE UNIQUE INDEX "ChatComputer_userId_computerId_key" ON "ChatComputer"("userId", "computerId");
CREATE INDEX "ChatComputerRequest_userId_answeredAt_createdAt_idx" ON "ChatComputerRequest"("userId", "answeredAt", "createdAt");
CREATE INDEX "ChatComputerRequest_channelId_idx" ON "ChatComputerRequest"("channelId");
CREATE INDEX "ChatComputerRequest_agentId_idx" ON "ChatComputerRequest"("agentId");

ALTER TABLE "ChatComputer" ADD CONSTRAINT "ChatComputer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatComputerRequest" ADD CONSTRAINT "ChatComputerRequest_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "ChatMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatComputerRequest" ADD CONSTRAINT "ChatComputerRequest_channelId_fkey" FOREIGN KEY ("channelId") REFERENCES "ChatChannel"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatComputerRequest" ADD CONSTRAINT "ChatComputerRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ChatComputerRequest" ADD CONSTRAINT "ChatComputerRequest_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seeded OFF, which is how a missing row already evaluates; the admin page needs
-- the row to turn it on.
INSERT INTO "FeatureFlag" ("id", "key", "displayName", "description", "enabled", "rolloutMode", "rolloutPercentage", "version", "updatedAt")
VALUES (
    'feature_messages_own_computer',
    'messages_own_computer',
    'Messages on your own computer',
    'Lets a person choose "I run it" for Messages, so their own computer answers. Turn on for everyone once the computer side has shipped (ADEV-1285); before that a message would wait forever.',
    true,
    'OFF',
    0,
    1,
    CURRENT_TIMESTAMP
)
ON CONFLICT ("key") DO NOTHING;
