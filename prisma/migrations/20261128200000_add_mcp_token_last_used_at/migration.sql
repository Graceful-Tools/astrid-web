-- ADEV-403: record when an access token last authenticated. Additive only: one
-- nullable column, no default, no backfill. Existing tokens read null ("Never used")
-- until their next request.

-- AlterTable
ALTER TABLE "MCPToken" ADD COLUMN "lastUsedAt" TIMESTAMP(3);
