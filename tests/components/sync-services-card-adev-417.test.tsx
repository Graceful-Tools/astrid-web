/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-417: the task-sync services are connected once, on the Agents & Connections page,
 * and each row says how many lists use it.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SyncServicesCard } from '@/components/Settings/SyncServicesCard'

vi.mock('@/lib/brand/capabilities', () => ({
  CAPABILITIES: { syncGoogleTasks: true, syncGithubIssues: true },
}))
vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: () => true }) }))
vi.mock('@/lib/api', () => ({
  apiGet: async (url: string) =>
    new Response(
      JSON.stringify(
        url.endsWith('/api/v1/integrations')
          ? { integrations: [{ provider: 'GITHUB_ISSUES', revokedAt: null }] }
          : url.includes('/sync/github/links')
            ? { links: [{ astridListId: 'a' }, { astridListId: 'b' }] }
            : {}
      )
    ),
}))

describe('SyncServicesCard (ADEV-417)', () => {
  it('ADEV-417: shows where each service is used and offers Connect only when not connected', async () => {
    render(<SyncServicesCard />)
    const github = await screen.findByText('Used by 2 lists')
    expect(github.closest('[data-sync-service="github"]')).not.toBeNull()
    const google = document.querySelector('[data-sync-service="google"]') as HTMLElement
    expect(google.textContent).toContain('Not connected')
    expect(google.querySelector('button')).not.toBeNull()
    expect(document.querySelector('[data-sync-service="github"] button')).toBeNull()
  })
})
