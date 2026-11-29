/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-446 — project settings is a near full-screen pop-up that saves as you go: no Save or Cancel,
 * Done closes, a failed save keeps what was typed and stays open (docs/specs/PROJECT_SETTINGS.md §1).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn(), apiPatch: vi.fn() }))
vi.mock('@/lib/api', () => api)
vi.mock('@/lib/client-projects', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/client-projects')>()),
  renameLoadedProject: vi.fn(),
}))
vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: (key: string) => key === 'project_settings' }),
}))

import { ProjectSettingsDialog } from '@/components/projects/ProjectSettingsDialog'
import { DIALOG_NEAR_FULLSCREEN } from '@/components/ui/dialog'
import { __clearProjectGoalsCache } from '@/hooks/use-project-goals'

describe('ADEV-446 project settings saves as you go', () => {
  const onOpenChange = vi.fn()
  beforeEach(() => {
    vi.clearAllMocks()
    __clearProjectGoalsCache()
    api.apiPatch.mockResolvedValue({})
    api.apiGet.mockImplementation(async (url: string) => ({
      json: async () => (url.endsWith('/goals') ? { canEdit: true, workByGoal: {}, goals: [], guardrails: [] } : { connectors: [] }),
    }))
  })

  const open = () =>
    render(
      <ProjectSettingsDialog
        projectId="p1"
        projectName="Astrid"
        projectDescription=""
        projectColor={null}
        open
        onOpenChange={onOpenChange}
      />,
    )

  it('ADEV-446: uses the shared near full-screen size, with the body alone scrolling, and has no Save or Cancel', () => {
    open()
    const dialog = screen.getByTestId('project-settings-dialog')
    for (const cls of DIALOG_NEAR_FULLSCREEN.split(' ')) expect(dialog.className).toContain(cls)
    expect(screen.getByTestId('project-settings-body').className).toContain('overflow-y-auto')
    expect(screen.queryByTestId('project-settings-save')).toBeNull()
    expect(screen.getByTestId('project-settings-done')).toBeTruthy()
  })

  it('ADEV-446: a name saves on blur and shows Saved', async () => {
    open()
    const input = screen.getByTestId('project-settings-name')
    fireEvent.change(input, { target: { value: 'Astrid 2' } })
    fireEvent.blur(input)
    await waitFor(() => expect(api.apiPatch).toHaveBeenCalledWith('/api/v1/projects/p1', { name: 'Astrid 2' }))
    expect((await screen.findByTestId('project-settings-status-name')).textContent).toBe('Saved')
  })

  it('ADEV-446: a failed save keeps the typed text, says so, and Done does not close', async () => {
    api.apiPatch.mockRejectedValue(new Error('no'))
    open()
    const input = screen.getByTestId('project-settings-name') as HTMLInputElement
    fireEvent.change(input, { target: { value: 'Kept' } })
    fireEvent.click(screen.getByTestId('project-settings-done'))
    expect((await screen.findByTestId('project-settings-status-name')).textContent).toContain('Could not save')
    expect(input.value).toBe('Kept')
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })

  it('ADEV-446: Done flushes a pending edit, then closes', async () => {
    open()
    fireEvent.change(screen.getByTestId('project-settings-description'), { target: { value: 'About' } })
    fireEvent.click(screen.getByTestId('project-settings-done'))
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
    expect(api.apiPatch).toHaveBeenCalledWith('/api/v1/projects/p1', { description: 'About' })
  })
})
