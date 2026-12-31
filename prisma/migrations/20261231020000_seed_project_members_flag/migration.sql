-- project_members feature flag (ADEV-1581). Seeded OFF, which is how a missing row
-- already evaluates; the admin page needs the row to save it.
INSERT INTO "FeatureFlag" ("id", "key", "displayName", "description", "enabled", "rolloutMode", "rolloutPercentage", "version", "updatedAt")
VALUES (
    'feature_project_members',
    'project_members',
    'Project members',
    'Adding, inviting and removing people in a project. Keep off until the access audit has passed (ADEV-1584). Turning it off takes nobody''s access away.',
    true,
    'OFF',
    0,
    1,
    CURRENT_TIMESTAMP
)
ON CONFLICT ("key") DO NOTHING;
