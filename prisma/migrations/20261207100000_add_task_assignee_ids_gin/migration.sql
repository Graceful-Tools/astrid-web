-- ADEV-661: additive. Serves the assigneeIds hasSome (&&) branch of unconnected-agent-tasks.
CREATE INDEX "Task_assigneeIds_idx" ON "Task" USING GIN ("assigneeIds");
