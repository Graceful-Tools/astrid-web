-- When a list moved into its project (ADEV-1599). Additive: nullable, no backfill.
ALTER TABLE "TaskList" ADD COLUMN "projectJoinedAt" TIMESTAMP(3);
