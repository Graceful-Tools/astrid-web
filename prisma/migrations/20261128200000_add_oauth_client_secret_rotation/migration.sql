-- ADEV-402: rotate a client secret with an overlap window (additive).
ALTER TABLE "OAuthClient" ADD COLUMN "previousClientSecret" TEXT,
ADD COLUMN "previousSecretExpiresAt" TIMESTAMP(3),
ADD COLUMN "secretRotatedAt" TIMESTAMP(3),
ADD COLUMN "secretRotatedById" TEXT;
