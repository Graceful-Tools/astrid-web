-- ADEV-1618: short-code sign-in (RFC 8628). Additive: one nullable column, one new table.
ALTER TABLE "User" ADD COLUMN "deviceSignInUntil" TIMESTAMP(3);

CREATE TABLE "OAuthDeviceCode" (
    "id" TEXT NOT NULL,
    "deviceCode" TEXT NOT NULL,
    "userCode" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "scopes" TEXT[],
    "userId" TEXT,
    "agentMailbox" TEXT,
    "approvedAt" TIMESTAMP(3),
    "deniedAt" TIMESTAMP(3),
    "usedAt" TIMESTAMP(3),
    "lastPolledAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OAuthDeviceCode_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OAuthDeviceCode_deviceCode_key" ON "OAuthDeviceCode"("deviceCode");
CREATE UNIQUE INDEX "OAuthDeviceCode_userCode_key" ON "OAuthDeviceCode"("userCode");
CREATE INDEX "OAuthDeviceCode_clientId_idx" ON "OAuthDeviceCode"("clientId");
CREATE INDEX "OAuthDeviceCode_userId_idx" ON "OAuthDeviceCode"("userId");
CREATE INDEX "OAuthDeviceCode_expiresAt_idx" ON "OAuthDeviceCode"("expiresAt");

ALTER TABLE "OAuthDeviceCode" ADD CONSTRAINT "OAuthDeviceCode_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "OAuthClient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OAuthDeviceCode" ADD CONSTRAINT "OAuthDeviceCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
