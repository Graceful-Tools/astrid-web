-- ADEV-798: APNs device tokens. Additive: one new table.
CREATE TABLE "ApnsDeviceToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'production',
    "platform" TEXT NOT NULL DEFAULT 'ios',
    "bundleId" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ApnsDeviceToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ApnsDeviceToken_userId_token_key" ON "ApnsDeviceToken"("userId", "token");
CREATE INDEX "ApnsDeviceToken_userId_isActive_idx" ON "ApnsDeviceToken"("userId", "isActive");

ALTER TABLE "ApnsDeviceToken" ADD CONSTRAINT "ApnsDeviceToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
