-- Board states hidden in a person's project view (ADEV-1443), under the name and with the
-- values "UserListViewPreference" has them (ADEV-397).
--
-- PURELY ADDITIVE: one nullable column, no default, no index, no rewrite of existing
-- rows. Null shows every state.
ALTER TABLE "ProjectBoardView" ADD COLUMN "filterHiddenStatuses" TEXT;
