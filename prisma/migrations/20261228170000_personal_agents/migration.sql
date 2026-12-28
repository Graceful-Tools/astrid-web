-- ADEV-1378: personal agents ("Jon's Claude"). An agent account gets a real owner, a kind and the
-- name its owner chose, and each list an agent is on says who may give it work there.
--
-- PURELY ADDITIVE. Three nullable columns on "User" with no default and no backfill: an agent
-- registered before this has its owner in "aiAgentConfig", which the code still reads
-- (lib/custom-agents/personal-agent.ts). The column on "ListMember" is added with a constant
-- default, which Postgres keeps in the catalog: no rewrite, no scan.
ALTER TABLE "User" ADD COLUMN "agentOwnerId" TEXT;
ALTER TABLE "User" ADD COLUMN "agentKind" TEXT;
ALTER TABLE "User" ADD COLUMN "agentChosenName" TEXT;

CREATE INDEX "User_agentOwnerId_idx" ON "User"("agentOwnerId");

ALTER TABLE "User" ADD CONSTRAINT "User_agentOwnerId_fkey"
  FOREIGN KEY ("agentOwnerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Rows that exist now read 'everyoneOnList', so an agent already on a list keeps the people who
-- can assign to it today. The next statement makes every row added after this one 'onlyMe'.
ALTER TABLE "ListMember" ADD COLUMN "agentWorkFrom" TEXT NOT NULL DEFAULT 'everyoneOnList';
ALTER TABLE "ListMember" ALTER COLUMN "agentWorkFrom" SET DEFAULT 'onlyMe';
