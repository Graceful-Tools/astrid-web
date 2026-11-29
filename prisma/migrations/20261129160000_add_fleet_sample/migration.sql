-- ADEV-451: one row per agent board per waiting-settle tick. Additive: a new table.
CREATE TABLE "FleetSample" (
    "id" TEXT NOT NULL,
    "listId" TEXT NOT NULL,
    "sampledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readyUnassigned" INTEGER NOT NULL,
    "readyByAssignee" JSONB NOT NULL DEFAULT '{}',
    "oldestReadyAgeSeconds" INTEGER,
    "doingLeased" INTEGER NOT NULL,
    "doingAwaitingDeploy" INTEGER NOT NULL,
    "doingOther" INTEGER NOT NULL,

    CONSTRAINT "FleetSample_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "FleetSample_listId_sampledAt_idx" ON "FleetSample"("listId", "sampledAt");
CREATE INDEX "FleetSample_sampledAt_idx" ON "FleetSample"("sampledAt");

ALTER TABLE "FleetSample" ADD CONSTRAINT "FleetSample_listId_fkey" FOREIGN KEY ("listId") REFERENCES "TaskList"("id") ON DELETE CASCADE ON UPDATE CASCADE;
