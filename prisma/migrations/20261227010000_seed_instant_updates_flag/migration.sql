-- instant_updates feature flag (ADEV-1293). Seeded OFF, so deploying changes nothing.
-- It applies only where REDIS_URL names the same database as the Upstash REST
-- credentials (lib/realtime/push-channel.ts).
INSERT INTO "FeatureFlag" ("id", "key", "displayName", "description", "enabled", "rolloutMode", "rolloutPercentage", "version", "updatedAt")
VALUES (
    'feature_instant_updates',
    'instant_updates',
    'Instant updates',
    'Messages and changes reach a person''s other devices at once instead of within 15 seconds. Needs REDIS_URL. Turning it off returns to checking every 15 seconds; nothing is lost.',
    false,
    'OFF',
    0,
    1,
    CURRENT_TIMESTAMP
)
ON CONFLICT ("key") DO NOTHING;
