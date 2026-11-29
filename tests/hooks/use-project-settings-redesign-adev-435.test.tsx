import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { FEATURE_KEYS } from '@/lib/feature-flags'
import { PROJECT_SETTINGS_FEATURE_KEY } from '@/lib/project-settings-shared'
import { useProjectSettingsRedesign } from '@/hooks/use-project-settings-redesign'

describe('project settings flag (ADEV-435)', () => {
  it('is a feature key, so the admin Features page lists it', () => {
    expect(FEATURE_KEYS).toContain(PROJECT_SETTINGS_FEATURE_KEY)
  })

  it('is off by default, before any flags have loaded', () => {
    const { result } = renderHook(() => useProjectSettingsRedesign())
    expect(result.current).toBe(false)
  })
})
