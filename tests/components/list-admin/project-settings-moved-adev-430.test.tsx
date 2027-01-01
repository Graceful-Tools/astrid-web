/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-474 (reversing ADEV-430) — list settings shows the same thing for everyone: the board row
 * holds the project picker, the task ID prefix and the statuses; the agent policy has one set of
 * controls per scope (docs/specs/PROJECT_SETTINGS.md).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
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

describe('ADEV-474 board row in list settings', () => {
  it('ADEV-474: the board row holds the project picker, the task ID prefix and the statuses', async () => {
    const { BoardViewSection } = await import('@/components/list-admin/BoardViewSection')
    const inProject = { ...list, projectId: 'p1' } as TaskList
    render(
      <BoardViewSection list={inProject} currentUserId="owner" canEditSettings onUpdate={() => {}} />,
    )
    expect(await screen.findByTestId('list-project-picker')).toBeTruthy()
    expect(screen.getByText('Disable Board')).toBeTruthy()
    expect(screen.queryByTestId('list-project-settings-link')).toBeNull()
    expect(within(screen.getByTestId('list-board-statuses')).getByText('Statuses')).toBeTruthy()
    await waitFor(() => expect(screen.getByDisplayValue('AWTD')).toBeTruthy())
  })
})

describe('ADEV-474 agent policy in list settings', () => {
  beforeEach(() => vi.restoreAllMocks())

  it('ADEV-474: both scopes are drawn, whatever the flag says', async () => {
    mockView()
    render(<OrchestrationPolicySection list={list} />)
    await waitFor(() => expect(screen.getByTestId('orchestration-policy-project')).toBeTruthy())
    expect(screen.getByTestId('orchestration-policy-list')).toBeTruthy()
    expect(screen.getByTestId('orchestration-list-merge')).toBeTruthy()
    expect(screen.queryByTestId('orchestration-follows-project')).toBeNull()
  })

  it('ADEV-474: the trade-off part draws apart from the agent controls, with no policy title', async () => {
    mockView()
    render(<OrchestrationPolicySection list={list} parts={['tradeoff']} />)
    await waitFor(() => expect(screen.getByTestId('orchestration-list-tradeoff')).toBeTruthy())
    const section = screen.getByTestId('orchestration-policy')
    expect(within(section).queryByTestId('orchestration-list-merge')).toBeNull()
    expect(within(section).queryByText('Orchestration policy')).toBeNull()
  })

  it('ADEV-430, ADEV-1684: a project draws its own policy alone, the agent controls and the trade-off apart', async () => {
    // What GET /projects/:id/orchestration-policy answers: no list, and one yes or no.
    global.fetch = vi.fn(async (url: string) => ({
      ok: true,
      json: async () => String(url).endsWith('/members')
        ? { members: [], canManage: true }
        : { projectId: 'p1', project, effective: resolvePolicy(project, null), canEdit: true },
    })) as never
    const { unmount } = render(<OrchestrationPolicySection project={{ id: 'p1' }} parts={['agents']} />)
    await waitFor(() => expect(screen.getByTestId('orchestration-project-merge')).toBeTruthy())
    expect(screen.queryByTestId('orchestration-project-tradeoff')).toBeNull()
    expect(screen.queryByTestId('orchestration-list-merge')).toBeNull()
    unmount()

    render(<OrchestrationPolicySection project={{ id: 'p1' }} parts={['tradeoff']} />)
    await waitFor(() => expect(screen.getByTestId('orchestration-project-tradeoff')).toBeTruthy())
    expect(within(screen.getByTestId('orchestration-policy')).queryByTestId('orchestration-project-merge')).toBeNull()
  })
})
