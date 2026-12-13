-- public_lists feature flag (ADEV-884). Seeded ALL so deploying changes nothing;
-- an admin turns it OFF to remove public lists for every user. A missing row also
-- evaluates as on (lib/feature-flags.ts DEFAULT_ON_FEATURE_KEYS).
INSERT INTO "FeatureFlag" ("id", "key", "displayName", "description", "enabled", "rolloutMode", "rolloutPercentage", "version", "updatedAt")
VALUES (
    'feature_public_lists',
    'public_lists',
    'Public lists',
    'Public list browsing, feeds and copying. Off hides them for everyone; owners and members keep their own lists.',
    true,
    'ALL',
    100,
    1,
    CURRENT_TIMESTAMP
)
ON CONFLICT ("key") DO NOTHING;
