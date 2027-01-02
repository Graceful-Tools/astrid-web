-- When this person was given the "Assigned to Me" saved filter (ADEV-1743). Additive: nullable, no backfill.
ALTER TABLE "User" ADD COLUMN "assignedToMeFilterAt" TIMESTAMP(3);
