/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-430 — project-level settings move out of list settings into the project screen
 * (docs/specs/PROJECT_SETTINGS.md §3). Behind the `project_settings_v2` flag: on, a list's agent
 * policy is one line and the project's controls are on the project screen; off, nothing changes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import OrchestrationPolicySection from '@/components/list-admin/OrchestrationPolicySection'
import { resolvePolicy } from '@/lib/orchestration-policy'
import type { TaskList } from '@/types/task'

vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: () => true }),
}))
vi.mock('@/lib/client-projects', () => ({
  fetchProjects: vi.fn(async () => [{ id: 'p1', name: 'Astrid', key: 'AWTD', ownerId: 'owner', members: [] }]),
  renameLoadedProject: vi.fn(),
  updateLoadedProject: vi.fn(),
}))

const project = { autonomy: { merge: 'allowed' as const } }

function mockView(listOverride: object | null = null) {
  global.fetch = vi.fn(() => Promise.resolve({
    ok: true,
    json: () => Promise.resolve({
      listId: 'list-1', projectId: 'p1', project, list: listOverride,
      effective: resolvePolicy(project, listOverride as never),
      canEdit: { list: true, project: true },
    }),
  } as Response)) as typeof fetch
}

const list = { id: 'list-1', name: 'Build', ownerId: 'owner', privacy: 'PRIVATE', members: [], admins: [], tasks: [] } as unknown as TaskList

describe('ADEV-430 board row in list settings', () => {
  it('ADEV-430: with the project screen on, Board View is one row linking to the project, with no picker or key rename', async () => {
    const { BoardViewSection } = await import('@/components/list-admin/BoardViewSection')
    const inProject = { ...list, projectId: 'p1' } as TaskList
    render(
      <BoardViewSection list={inProject} currentUserId="owner" canEditSettings onUpdate={() => {}} />,
    )
    expect((await screen.findByTestId('list-project-settings-link')).textContent).toBe('Astrid')
    expect(screen.getByText('Disable Board')).toBeTruthy()
    expect(screen.queryByTestId('list-project-picker')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Task ID prefix' })).toBeNull()
  })
})

describe('ADEV-430 agent policy in list settings', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('ADEV-430: a list in a project says it follows the project, and Change for this list opens its own controls', async () => {
    mockView()
    render(<OrchestrationPolicySection list={list} followsProject />)
    await waitFor(() => expect(screen.getByTestId('orchestration-follows-project')).toBeTruthy())
    expect(screen.getByTestId('orchestration-follows-project').textContent).toBe('Follows the project')
    // The project's controls are not edited here.
    expect(screen.queryByTestId('orchestration-project-merge')).toBeNull()

    fireEvent.click(screen.getByTestId('orchestration-change-for-list'))
    expect(screen.getByTestId('orchestration-list-merge')).toBeTruthy()
    expect(screen.queryByTestId('orchestration-project-merge')).toBeNull()
    // The list's own trade-off policy stays with its list controls.
    expect(screen.getByTestId('orchestration-list-tradeoff')).toBeTruthy()
  })

  it('ADEV-430: with the project screen off, both scopes are drawn as before', async () => {
    mockView()
    render(<OrchestrationPolicySection list={list} />)
    await waitFor(() => expect(screen.getByTestId('orchestration-policy-project')).toBeTruthy())
    expect(screen.getByTestId('orchestration-policy-list')).toBeTruthy()
    expect(screen.queryByTestId('orchestration-follows-project')).toBeNull()
  })

  it('ADEV-430: the project screen draws the agent controls without the trade-off, and the trade-off apart', async () => {
    mockView()
    const { unmount } = render(<OrchestrationPolicySection list={list} scopes={['project']} parts={['agents']} />)
    await waitFor(() => expect(screen.getByTestId('orchestration-project-merge')).toBeTruthy())
    expect(screen.queryByTestId('orchestration-project-tradeoff')).toBeNull()
    expect(screen.queryByTestId('orchestration-list-merge')).toBeNull()
    unmount()

    render(<OrchestrationPolicySection list={list} scopes={['project']} parts={['tradeoff']} />)
    await waitFor(() => expect(screen.getByTestId('orchestration-project-tradeoff')).toBeTruthy())
    expect(within(screen.getByTestId('orchestration-policy')).queryByTestId('orchestration-project-merge')).toBeNull()
  })
})
