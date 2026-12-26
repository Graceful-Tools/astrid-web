/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-4 — the project board's design: "Rows should be same height. Columns
 * should snap in mobile web view."
 *
 *   - Every swimlane row has the same fixed height whatever its cards, and each
 *     cell scrolls its own cards inside it (the list board's columns do the
 *     same), so a busy list cannot stretch its row.
 *   - One-column (mobile) mode makes the board a snap carousel with the list
 *     board's own classes: every column header and cell is scroller-wide and
 *     snaps to its start, and each cell names its row's list, since a
 *     scroller-wide cell leaves no room for the row-header column.
 *
 * jsdom draws nothing, so these pin the classes; the heights themselves were
 * measured in a browser (see the ADEV-4 PR).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { Task, TaskList } from '@/types/task'

const projects = vi.hoisted(() => [
  { id: 'p1', name: 'Astrid', customStates: [], lists: [{ id: 'web' }, { id: 'ios' }] },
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
  TaskRowContent: ({ task }: { task: Task }) => <span>{task.title}</span>,
}))

import { ProjectBoard } from '@/components/projects/ProjectBoard'

function list(id: string, name: string): TaskList {
  return {
    id, name, color: '#000', ownerId: 'u1', privacy: 'PRIVATE', listType: 'regular',
    projectId: 'p1', createdAt: new Date(), updatedAt: new Date(),
  } as TaskList
}
const lists = [list('web', 'Web'), list('ios', 'iOS')]

function task(id: string, listId: string, statusRole: string | null): Task {
  return {
    id, title: `Task ${id}`, completed: false, priority: 0, statusRole,
    lists: [lists.find(l => l.id === listId)!], createdAt: new Date(), updatedAt: new Date(),
  } as unknown as Task
}

// Web is busy (six cards in Doing); iOS has one card. Their rows must still match.
const tasks = [
  ...Array.from({ length: 6 }, (_, i) => task(`w${i}`, 'web', 'doing')),
  task('i0', 'ios', null),
]

function renderBoard(isOneColumn = false) {
  return render(
    <ProjectBoard
      projectId="p1"
      projectName="Astrid"
      lists={lists}
      allTasks={tasks}
      currentUser={{ id: 'u1' } as never}
      onUpdateTask={vi.fn()}
      onCreateTask={vi.fn(async () => null)}
      isOneColumn={isOneColumn}
    />,
  )
}

const classesOf = (element: HTMLElement) => element.className.split(/\s+/)

beforeEach(() => {
  api.apiGet.mockReset()
  api.apiGet.mockResolvedValue({ ok: true, json: async () => ({ listIds: null }) } as Response)
})

describe('ADEV-4 project board design', () => {
  it('ADEV-4: every row has the same fixed height, and each cell scrolls its own cards', async () => {
    renderBoard()
    const web = await screen.findByTestId('project-board-row-web')
    const ios = screen.getByTestId('project-board-row-ios')

    // ADEV-63: the row is a header strip plus the list's own board, and the
    // fixed height is on each column's card area, not on the row.
    expect(classesOf(web)).not.toContain('h-80')
    expect(classesOf(ios)).not.toContain('h-80')

    for (const cell of [screen.getByTestId('project-board-cell-web-doing'), screen.getByTestId('project-board-cell-ios-doing')]) {
      expect(classesOf(cell)).toEqual(expect.arrayContaining(['flex', 'flex-col', 'min-h-0']))
      const body = cell.querySelector('[data-testid^="project-board-cell-body-"]') as HTMLElement
      expect(body).not.toBeNull()
      expect(classesOf(body)).toEqual(expect.arrayContaining(['flex-1', 'overflow-y-auto']))
      expect(classesOf(body)).not.toContain('h-64')
    }
  })

  it('ADEV-4: on mobile the columns snap, one scroller-wide column at a time', async () => {
    renderBoard(true)
    await screen.findByTestId('project-board-row-web')

    const scroller = screen.getByTestId('project-board-scroller')
    expect(classesOf(scroller)).toEqual(expect.arrayContaining(['snap-y', 'snap-mandatory', 'overflow-y-auto', 'overflow-x-hidden', 'overscroll-contain']))

    // ADEV-924: the board scrolls only vertically; each row scrolls sideways by itself.
    expect(classesOf(scroller)).not.toContain('snap-both')
    expect(classesOf(screen.getByTestId('project-board-row-web').querySelector('.board-row') as HTMLElement))
      .toEqual(expect.arrayContaining(['snap-x', 'snap-mandatory', 'overflow-x-auto', 'overflow-y-hidden']))

    // ADEV-922: each row is one screen tall and snaps, so a vertical swipe moves a row at a time.
    const row = screen.getByTestId('project-board-row-web')
    expect(classesOf(row)).toEqual(expect.arrayContaining(['h-full', 'snap-start', 'shrink-0']))
    const body = screen.getByTestId('project-board-cell-web-doing').querySelector('[data-testid^="project-board-cell-body-"]') as HTMLElement
    expect(classesOf(body)).toEqual(expect.arrayContaining(['flex-1', 'overflow-y-auto']))
    expect(classesOf(body)).not.toContain('h-64')

    const snappers = [
      screen.getByTestId('project-board-cell-web-doing'),
      screen.getByTestId('project-board-cell-ios-__virtual_inbox__'),
    ]
    for (const element of snappers) {
      expect(classesOf(element)).toEqual(expect.arrayContaining(['snap-start', 'w-full', 'shrink-0']))
    }

    // No room for the row-header column, so each cell names its list instead.
    expect(screen.queryAllByRole('rowheader')).toHaveLength(0)
    expect(screen.getByTestId('project-board-cell-ios-doing')).toHaveTextContent('iOS')
    expect(screen.getAllByTestId('project-board-remove-web').length).toBeGreaterThan(0)
  })

  it('ADEV-4: on desktop the board keeps the lane headers', async () => {
    renderBoard(false)
    await screen.findByTestId('project-board-row-web')
    expect(screen.getByTestId('project-board-row-header-web')).toBeInTheDocument()
    expect(screen.getByTestId('project-board-row-header-ios')).toBeInTheDocument()
  })

  it('ADEV-1270: wide, each list is its name above the list board\'s own scroller', async () => {
    renderBoard(false)
    const row = await screen.findByTestId('project-board-row-web')
    // One list per screen, name included, and the board stops only on whole lists.
    expect(classesOf(row)).toEqual(expect.arrayContaining(['snap-start', 'h-full', 'shrink-0']))
    const scroller = classesOf(screen.getByTestId('project-board-scroller'))
    expect(scroller).toEqual(expect.arrayContaining(['snap-y', 'snap-mandatory', 'overflow-y-auto', 'overflow-x-hidden']))
    expect(scroller).not.toContain('snap-both')

    // `.board-scroller` is what the shared column widths read (styles/components.css), so without it an
    // iPad with the sidebar out squeezed in a third column. Every list has its own.
    for (const id of ['web', 'ios']) {
      const lane = screen.getByTestId(`project-board-row-${id}`)
      const board = lane.querySelector('.board-scroller') as HTMLElement
      expect(board).not.toBeNull()
      expect(classesOf(board)).toEqual(expect.arrayContaining(['snap-x', 'snap-mandatory', 'overflow-x-auto', 'overflow-y-hidden', 'scroll-px-4']))
      // The name is above the sideways scroller, so it stays in view at the right-most column (ADEV-1265).
      const header = screen.getByTestId(`project-board-row-header-${id}`)
      expect(board).not.toContainElement(header)
      expect(board.querySelectorAll('.board-column').length).toBeGreaterThan(3)
    }
  })

  it('ADEV-1270: a sideways wheel pages the list under the pointer only', async () => {
    const scrolled: Element[] = []
    const original = Element.prototype.scrollTo
    Element.prototype.scrollTo = function (this: Element) { scrolled.push(this) } as typeof original
    try {
      renderBoard(false)
      const row = await screen.findByTestId('project-board-row-ios')
      const board = row.querySelector('.board-scroller') as HTMLElement
      fireEvent.wheel(board, { deltaX: 120, deltaY: 0 })
      expect(scrolled).toEqual([board])
    } finally {
      Element.prototype.scrollTo = original
    }
  })
})
