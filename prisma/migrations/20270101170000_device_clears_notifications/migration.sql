-- ADEV-1695: which app builds understand the silent "cleared elsewhere" push. Additive.
ALTER TABLE "ApnsDeviceToken" ADD COLUMN "clearsNotifications" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "FcmDeviceToken" ADD COLUMN "clearsNotifications" BOOLEAN NOT NULL DEFAULT false;
