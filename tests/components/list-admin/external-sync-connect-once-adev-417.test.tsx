/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-417: list settings pick from services already connected. They never start an
 * authorization flow of their own; with nothing connected they point at the Agents &
 * Connections page, where the service is added once.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { ExternalSyncSection } from '@/components/list-admin/ExternalSyncSection'
import type { TaskList } from '@/types/task'

vi.mock('@/lib/brand/capabilities', () => ({
  CAPABILITIES: { syncGoogleTasks: true, syncGithubIssues: true },
}))
vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: () => true }) }))

const list = { id: 'list-1', name: 'L' } as TaskList

beforeEach(() => {
  global.fetch = vi.fn((url: string | URL | Request) => {
    const body = String(url).endsWith('/api/v1/integrations') ? { integrations: [] } : {}
    return Promise.resolve({ ok: true, json: () => Promise.resolve(body) } as Response)
  }) as typeof fetch
})

describe('ExternalSyncSection (ADEV-417)', () => {
  it('ADEV-417: an unconnected service links to Agents & Connections instead of authorizing', async () => {
    render(<ExternalSyncSection list={list} />)
    const links = await waitFor(() => {
      const found = screen.getAllByRole('link')
      expect(found.length).toBeGreaterThan(0)
      return found
    })
    for (const link of links) expect(link.getAttribute('href')).toBe('/settings/agents-connections')
    expect(screen.queryByRole('button', { name: 'Connect' })).toBeNull()
    expect(
      vi.mocked(global.fetch).mock.calls.some(([u]) => String(u).includes('/authorize'))
    ).toBe(false)
  })
})
