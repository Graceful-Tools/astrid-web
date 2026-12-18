/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-948 — the project board's cards take the same handlers as the status
 * board's: `isMobile` follows the one-column layout and a public task's copy
 * button copies through the board's `onCopyTask`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { Task, TaskList } from '@/types/task'

const projects = vi.hoisted(() => [
  { id: 'p1', name: 'Astrid', customStates: [], lists: [{ id: 'web' }] },
])
vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => projects),
  peekLoadedProjects: vi.fn(() => projects),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  __clearLoadedProjectsCache: vi.fn(),
}))

const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', () => api)

const seen = vi.hoisted(() => ({ props: [] as Array<{ isMobile?: boolean; onCopyPublic: () => void }> }))
vi.mock('@/components/task-row-content', () => ({
  TaskRowContent: (props: { task: Task; isMobile?: boolean; onCopyPublic: () => void }) => {
    seen.props.push(props)
    return <span>{props.task.title}</span>
  },
}))

import { ProjectBoard } from '@/components/projects/ProjectBoard'

const list = {
  id: 'web', name: 'Web', color: '#000', ownerId: 'u1', privacy: 'PRIVATE', listType: 'regular',
  projectId: 'p1', createdAt: new Date(), updatedAt: new Date(),
} as TaskList
const task = {
  id: 't1', title: 'Fix it', completed: false, priority: 0, statusRole: 'doing',
  lists: [list], createdAt: new Date(), updatedAt: new Date(),
} as unknown as Task

function renderBoard(extra: Partial<React.ComponentProps<typeof ProjectBoard>> = {}) {
  return render(
    <ProjectBoard
      projectId="p1"
      projectName="Astrid"
      lists={[list]}
      allTasks={[task]}
      currentUser={{ id: 'u1' } as never}
      onUpdateTask={vi.fn()}
      onCreateTask={vi.fn(async () => null)}
      {...extra}
    />,
  )
}

beforeEach(() => {
  seen.props = []
  api.apiGet.mockReset()
  api.apiGet.mockResolvedValue({ ok: true, json: async () => ({ listIds: null }) } as Response)
})

describe('ADEV-948 project board card parity', () => {
  it('passes isMobile to a card in the one-column layout', async () => {
    renderBoard({ isOneColumn: true })
    await screen.findByText('Fix it')
    expect(seen.props.length).toBeGreaterThan(0)
    expect(seen.props.every(props => props.isMobile === true)).toBe(true)
  })

  it('copies a public task through onCopyTask', async () => {
    const onCopyTask = vi.fn(async () => {})
    renderBoard({ onCopyTask })
    await screen.findByText('Fix it')
    await seen.props[seen.props.length - 1].onCopyPublic()
    expect(onCopyTask).toHaveBeenCalledWith('t1')
  })
})
