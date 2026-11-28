-- The board states a user hides in a list's view (ADEV-397).
-- Holds comma-separated board-column ids ("waiting,__done__"); null = hide none.
--
-- PURELY ADDITIVE: one nullable column, no default, no backfill. Code that
-- predates it never selects it by name, so it is safe to apply ahead of the
-- code that reads it.

-- AlterTable
ALTER TABLE "UserListViewPreference" ADD COLUMN "filterHiddenStatuses" TEXT;
