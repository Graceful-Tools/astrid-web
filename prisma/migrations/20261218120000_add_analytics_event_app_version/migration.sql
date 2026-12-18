-- ADEV-936: which client build sent each analytics event. Additive and nullable: old rows read as
-- "not recorded", and no backfill is possible (the request is gone).
ALTER TABLE "AnalyticsEvent" ADD COLUMN "appVersion" TEXT;
