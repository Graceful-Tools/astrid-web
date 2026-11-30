/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-179 — a project's goals and guardrails on its board (everyone) and in its settings (owner or
 * admin). The board shows nothing when the project states nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn(), apiPatch: vi.fn() }))
vi.mock('@/lib/api', () => api)
vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => []),
  peekLoadedProjects: vi.fn(() => []),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  renameLoadedProject: vi.fn(),
  removeLoadedProject: vi.fn(),
  fetchProjects: vi.fn(async () => []),
}))
vi.mock('next-auth/react', () => ({ useSession: () => ({ data: { user: { id: 'u1' } } }) }))

import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { __clearProjectGoalsCache } from '@/hooks/use-project-goals'
import { withoutDraftIds } from '@/components/projects/ProjectGoalsEditor'

const STATED = {
  goals: [{ id: 'returns', statement: 'Maximise long-term returns', measure: 'IRR', target: '≥ 8%/yr', current: '6.1%' }],
  guardrails: [
    { id: 'law', statement: 'Break no applicable laws', kind: 'stated' },
    { id: 'conc', statement: 'No more than 20% in one position', kind: 'enforced' },
  ],
}

function respond(goals: unknown, canEdit = false) {
  api.apiGet.mockImplementation(async (url: string) => ({
    json: async () => (url.endsWith('/goals') ? { projectId: 'p1', ...(goals as object), canEdit } : { listIds: [] }),
  }))
}

const renderBoard = (canEditSettings = false) =>
  render(
    <ProjectBoard
      projectId="p1"
      projectName="Fund"
      canEditSettings={canEditSettings}
      lists={[]}
      allTasks={[]}
      onUpdateTask={() => {}}
      onCreateTask={async () => null}
    />,
  )

describe('ADEV-179 project goals on the board', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    __clearProjectGoalsCache()
  })

  it('ADEV-367: leaves goals and guardrails off the board header', async () => {
    respond(STATED)
    renderBoard()
    await waitFor(() => expect(api.apiGet).toHaveBeenCalled())
    expect(screen.queryByTestId('project-goals-strip')).toBeNull()
    expect(screen.queryByText(/Goals: 1/)).toBeNull()
  })

})

describe('ADEV-179 project goals in settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    __clearProjectGoalsCache()
  })

  // Goals are edited in a list's settings now (ADEV-474, ADEV-477); the group dialog has none.
  it('ADEV-477: the project group dialog offers no goals editor', async () => {
    respond(STATED, true)
    renderBoard(true)
    fireEvent.click(screen.getByTestId('project-board-settings'))
    expect(await screen.findByTestId('project-settings-dialog')).toBeTruthy()
    expect(screen.queryByTestId('project-goals-add-goal')).toBeNull()
  })

  it('withoutDraftIds keeps stored ids and drops the editor\'s', () => {
    expect(
      withoutDraftIds({ goals: [{ id: 'g-draft-1', statement: 'A' }, { id: 'keep', statement: 'B' }], guardrails: [] }),
    ).toEqual({ goals: [{ id: undefined, statement: 'A' }, { id: 'keep', statement: 'B' }], guardrails: [] })
  })
})
