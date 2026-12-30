-- ADEV-1509: FCM device tokens for Android push. Additive: one new table.
CREATE TABLE "FcmDeviceToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "packageName" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FcmDeviceToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "FcmDeviceToken_userId_token_key" ON "FcmDeviceToken"("userId", "token");
CREATE INDEX "FcmDeviceToken_userId_isActive_idx" ON "FcmDeviceToken"("userId", "isActive");

ALTER TABLE "FcmDeviceToken" ADD CONSTRAINT "FcmDeviceToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
