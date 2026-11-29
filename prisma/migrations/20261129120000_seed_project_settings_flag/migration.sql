-- project_settings feature flag (ADEV-435). Seeded OFF, which is how a missing row
-- already evaluates; the admin page needs the row to save it.
INSERT INTO "FeatureFlag" ("id", "key", "displayName", "description", "enabled", "rolloutMode", "rolloutPercentage", "version", "updatedAt")
VALUES (
    'feature_project_settings',
    'project_settings',
    'Project settings',
    'The redesigned project settings screen and the project-level settings moved out of list settings.',
    true,
    'OFF',
    0,
    1,
    CURRENT_TIMESTAMP
)
ON CONFLICT ("key") DO NOTHING;
