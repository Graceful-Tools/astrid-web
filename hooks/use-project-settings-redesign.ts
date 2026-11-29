"use client"

/**
 * Does the signed-in person get the redesigned project settings (ADEV-435)? Off by default: the
 * existing project dialog, goals editor and list settings stay exactly as they are. The flag gates UI
 * only; stored data and APIs are the same either way.
 */
import { useFeatureFlags } from '@/contexts/feature-flag-context'
import { PROJECT_SETTINGS_FEATURE_KEY } from '@/lib/project-settings-shared'

export function useProjectSettingsRedesign(): boolean {
  const { isEnabled } = useFeatureFlags()
  return isEnabled(PROJECT_SETTINGS_FEATURE_KEY)
}
