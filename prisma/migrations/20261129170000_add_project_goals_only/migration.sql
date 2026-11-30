-- ADEV-476: a project that only holds one list's goals and guardrails, linked from the list.
-- Additive: two new nullable/defaulted columns, an index and a foreign key. No data is rewritten.
ALTER TABLE "Project" ADD COLUMN "goalsOnly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "TaskList" ADD COLUMN "goalsProjectId" TEXT;
CREATE INDEX "TaskList_goalsProjectId_idx" ON "TaskList"("goalsProjectId");
ALTER TABLE "TaskList" ADD CONSTRAINT "TaskList_goalsProjectId_fkey" FOREIGN KEY ("goalsProjectId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
