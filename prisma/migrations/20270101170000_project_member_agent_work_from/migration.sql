-- ADEV-1683: an agent can be in a project, and its owner says once who may give it work on the
-- project's lists. The same column "ListMember" has for one list.
--
-- PURELY ADDITIVE. A constant default, which Postgres keeps in the catalog: no rewrite, no scan.
-- No agent is in a project yet, so nobody's choice changes.
ALTER TABLE "ProjectMember" ADD COLUMN "agentWorkFrom" TEXT NOT NULL DEFAULT 'onlyMe';
