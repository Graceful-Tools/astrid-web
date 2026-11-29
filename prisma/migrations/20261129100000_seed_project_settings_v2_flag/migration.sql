-- project_settings_v2 feature flag (ADEV-429 / ADEV-435). Seeded OFF, which is how a
-- missing row already evaluates; the admin page needs the row to save it.
INSERT INTO "FeatureFlag" ("id", "key", "displayName", "description", "enabled", "rolloutMode", "rolloutPercentage", "version", "updatedAt")
VALUES (
    'feature_project_settings_v2',
    'project_settings_v2',
    'New project settings',
    'The one sectioned project settings screen, goals and guardrails first.',
    true,
    'OFF',
    0,
    1,
    CURRENT_TIMESTAMP
)
ON CONFLICT ("key") DO NOTHING;
