-- Stuck task escalation (docs/specs/STUCK_TASK_ESCALATION.md): additive, nullable.
ALTER TABLE "Task" ADD COLUMN "attentionReason" TEXT;
ALTER TABLE "Task" ADD COLUMN "attentionAt" TIMESTAMP(3);
