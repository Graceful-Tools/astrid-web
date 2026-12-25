/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-63 — the boards match the iPhone reference: a card shows its task id,
 * an empty column shows Astrid's empty state, each column header is just a name
 * and a count, a list's row is a header strip over its own board, the project
 * name is not repeated as an h1, and Add list offers New List….
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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
vi.mock('@/components/task-row-content', () => ({
  TaskRowContent: ({ task, identifier }: { task: Task; identifier?: string | null }) => (
    <span>{identifier ? `${identifier} ` : ''}{task.title}</span>
  ),
}))

import { ProjectBoard } from '@/components/projects/ProjectBoard'

const list = {
  id: 'web', name: 'Web', color: '#000', ownerId: 'u1', privacy: 'PRIVATE', listType: 'regular',
  projectId: 'p1', createdAt: new Date(), updatedAt: new Date(),
} as TaskList
const doingTask = {
  id: 't1', title: 'Fix it', identifier: 'ADEV-9', completed: false, priority: 0, statusRole: 'doing',
  lists: [list], createdAt: new Date(), updatedAt: new Date(),
} as unknown as Task

function renderBoard(extra: Partial<React.ComponentProps<typeof ProjectBoard>> = {}) {
  return render(
    <ProjectBoard
      projectId="p1"
      projectName="Astrid"
      lists={[list]}
      allTasks={[doingTask]}
      currentUser={{ id: 'u1' } as never}
      onUpdateTask={vi.fn()}
      onCreateTask={vi.fn(async () => null)}
      {...extra}
    />,
  )
}

beforeEach(() => {
  api.apiGet.mockReset()
  api.apiGet.mockResolvedValue({ ok: true, json: async () => ({ listIds: null }) } as Response)
})

describe('ADEV-63 project board', () => {
  it('ADEV-63: a card shows its task id', async () => {
    renderBoard()
    expect(await screen.findByText('ADEV-9 Fix it')).toBeInTheDocument()
  })

  it('ADEV-63: an empty column shows the empty state, not a dashed drop box', async () => {
    renderBoard()
    const ready = await screen.findByTestId('project-board-cell-body-web-ready')
    expect(within(ready).getByTestId('empty-state')).toBeInTheDocument()
    expect(screen.queryByText('Drop tasks here')).toBeNull()
  })

  it('ADEV-63: each column has its own name and count, no shared header row; ADEV-500: led by its state symbol', async () => {
    renderBoard()
    const header = await screen.findByTestId('project-board-cell-header-web-doing')
    expect(header).toHaveTextContent('Doing')
    expect(header).toHaveTextContent('1')
    expect(within(header).getByTestId('board-column-symbol')).toHaveAttribute('data-symbol', 'doing')
    expect(within(await screen.findByTestId('project-board-cell-header-web-__virtual_done__')).getByTestId('board-column-symbol')).toHaveAttribute('data-symbol', 'done')
    expect(screen.queryByTestId('project-board-column-headers')).toBeNull()
    expect(screen.queryByRole('columnheader')).toBeNull()
  })

  it('ADEV-1231: the project header is the list header card, one h1 naming the project', async () => {
    renderBoard()
    await screen.findByTestId('project-board-row-web')
    const title = screen.getByRole('heading', { level: 1 })
    expect(title).toHaveTextContent('Astrid')
    expect(title.closest('.desktop-list-header-card')).not.toBeNull()
  })

  it('ADEV-911: the project view has no Add list button; lists are added from the sidebar', async () => {
    renderBoard()
    await screen.findByTestId('project-board-row-web')
    expect(screen.queryByTestId('project-board-add-list')).toBeNull()
  })
})
