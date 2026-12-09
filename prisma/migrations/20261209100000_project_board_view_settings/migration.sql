-- The person's project view on ProjectBoardView (ADEV-735): mode, sort, filters and
-- the default list, beside the rows saved by AWTD-1660.
--
-- PURELY ADDITIVE: ten nullable columns, no default, no index, no rewrite of existing
-- rows. Null reads as "the platform's default view".
ALTER TABLE "ProjectBoardView"
  ADD COLUMN "viewMode" TEXT,
  ADD COLUMN "sortBy" TEXT,
  ADD COLUMN "filterPriority" TEXT,
  ADD COLUMN "filterAssignee" TEXT,
  ADD COLUMN "filterDueDate" TEXT,
  ADD COLUMN "filterCompletion" TEXT,
  ADD COLUMN "filterRepeating" TEXT,
  ADD COLUMN "filterAssignedBy" TEXT,
  ADD COLUMN "filterInLists" TEXT,
  ADD COLUMN "defaultListId" TEXT;
