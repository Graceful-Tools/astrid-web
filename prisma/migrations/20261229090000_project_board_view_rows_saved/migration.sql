-- Whether a person ever chose their project board's rows (ADEV-1442). Saving only a
-- filter creates the row with no lists, which read back as "every list removed".
--
-- PURELY ADDITIVE: one nullable column, no default, no index, no rewrite of existing
-- rows. Null reads as "saved before this column".
ALTER TABLE "ProjectBoardView" ADD COLUMN "rowsSaved" BOOLEAN;
