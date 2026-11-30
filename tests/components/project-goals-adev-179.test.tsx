/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-179 — a project's goals and guardrails on its board (everyone); they are edited
 * in list settings (ADEV-474). The board shows nothing when the project states nothing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn(), apiPatch: vi.fn() }))
vi.mock('@/lib/api', () => api)
vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => []),
  peekLoadedProjects: vi.fn(() => []),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  renameLoadedProject: vi.fn(),
}))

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

// Editing goals moved to list settings (ADEV-474); the editor's own tests are in
// project-goals-cards-adev-367.test.tsx and project-goal-sources-adev-475.test.tsx.
describe('ADEV-179 project goals editor helpers', () => {
  it('withoutDraftIds keeps stored ids and drops the editor\'s', () => {
    expect(
      withoutDraftIds({ goals: [{ id: 'g-draft-1', statement: 'A' }, { id: 'keep', statement: 'B' }], guardrails: [] }),
    ).toEqual({ goals: [{ id: undefined, statement: 'A' }, { id: 'keep', statement: 'B' }], guardrails: [] })
  })
})
