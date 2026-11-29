/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-429 — one project settings screen: Goals & guardrails first, Data sources, then Basics
 * (docs/specs/PROJECT_SETTINGS.md §1–§2), with each goal's live state where it is edited.
 * Behind the `project_settings_v2` flag (ADEV-435): off keeps the original dialog.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn(), apiPatch: vi.fn() }))
vi.mock('@/lib/api', () => api)
vi.mock('@/lib/client-projects', () => ({ renameLoadedProject: vi.fn() }))
const flags = vi.hoisted(() => ({ on: true }))
vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: (key: string) => key === 'project_settings_v2' && flags.on }),
}))

import { ProjectSettingsDialog } from '@/components/projects/ProjectSettingsDialog'
import { __clearProjectGoalsCache } from '@/hooks/use-project-goals'

const goalsBody = {
  canEdit: true,
  workByGoal: { g1: 3 },
  goals: [{ id: 'g1', statement: 'Grow', target: '200', current: '50' }],
  guardrails: [],
}

describe('ADEV-429 project settings screen', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    flags.on = true
    __clearProjectGoalsCache()
    api.apiGet.mockImplementation(async (url: string) => ({
      json: async () => (url.endsWith('/goals') ? goalsBody : { connectors: [] }),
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
        onOpenChange={() => {}}
      />,
    )

  it('ADEV-429: sections run Goals & guardrails, Data sources, Basics, with links to each', async () => {
    open()
    const sections = [
      screen.getByTestId('project-settings-section-goals'),
      screen.getByTestId('project-settings-section-sources'),
      screen.getByTestId('project-settings-section-basics'),
    ]
    expect(sections[0].compareDocumentPosition(sections[1]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(sections[1].compareDocumentPosition(sections[2]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByTestId('project-settings-nav').querySelectorAll('a')).toHaveLength(3)
    expect(screen.getByTestId('project-settings-name')).toBeTruthy()
    expect(screen.getByTestId('project-settings-description')).toBeTruthy()
  })

  it('ADEV-429: each stored goal shows its percent of target and tasks served', async () => {
    open()
    const live = await screen.findByTestId('project-goal-live')
    await waitFor(() => expect(live.textContent).toContain('25%'))
    expect(live.textContent).toContain('3')
  })

  it('ADEV-429: with the flag off the new screen is not reachable and the original dialog stays', async () => {
    flags.on = false
    open()
    expect(screen.queryByTestId('project-settings-nav')).toBeNull()
    expect(screen.queryByTestId('project-settings-section-goals')).toBeNull()
    expect(screen.getByTestId('project-settings-name')).toBeTruthy()
    await screen.findByText('Grow', { exact: false }).catch(() => undefined)
    expect(screen.queryByTestId('project-goal-live')).toBeNull()
  })
})
