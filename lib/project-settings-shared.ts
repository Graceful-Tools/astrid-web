/**
 * Client-safe key for the project settings redesign (ADEV-435, spec:
 * docs/specs/PROJECT_SETTINGS.md). Import-free like lib/goal-signals-shared.ts, because
 * lib/feature-flags reaches lib/prisma, which a client component must not import.
 */

export const PROJECT_SETTINGS_FEATURE_KEY = 'project_settings' as const
