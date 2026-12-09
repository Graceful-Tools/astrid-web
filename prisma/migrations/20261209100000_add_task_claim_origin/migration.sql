-- ADEV-733: where the current claim came from. Additive: five nullable columns, no backfill.
ALTER TABLE "Task" ADD COLUMN "claimDevice" TEXT,
ADD COLUMN "claimSession" TEXT,
ADD COLUMN "claimSessionUrl" TEXT,
ADD COLUMN "claimCommentId" TEXT,
ADD COLUMN "claimStartedAt" TIMESTAMP(3);
