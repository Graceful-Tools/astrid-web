/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1470 — the project board built the ids a Shift or Cmd/Ctrl+click reaches again for every
 * card, so the work grew with the square of the cards. They are built once per board and once per
 * column, and selecting works as it did on the flat, grouped and filtered boards.
 *
 * Asked of the real astrid-core build vendored in packages/astrid-rules, not a stand-in.
 */
import path from 'node:path'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Task, TaskList, User } from '@/types/task'

const projects = vi.hoisted(() => [{ id: 'p1', name: 'Astrid', customStates: [], lists: [] }])
vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => projects),
  peekLoadedProjects: vi.fn(() => projects),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  __clearLoadedProjectsCache: vi.fn(),
}))
const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', () => api)

import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { BulkSelectionProvider } from '@/hooks/task-manager/bulk-selection-context'
import { useBulkSelection } from '@/hooks/task-manager/useBulkSelection'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { setProjectViewCore } from '@/lib/project-view'
import type { ClickModifiers } from '@/lib/selection'

const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))
const me = { id: 'u1', name: 'Jo', email: 'jo@example.com' } as User

const list = (id: string, createdAt: number) => ({
  id, name: id, color: '#000', ownerId: 'u1', owner: me, privacy: 'PRIVATE', listType: 'regular',
  projectId: 'p1', createdAt: new Date(createdAt), updatedAt: new Date(0),
}) as unknown as TaskList
const web = list('web', 0)
const ios = list('ios', 1)

const task = (id: string, inList: TaskList, statusRole: string, priority = 3) => ({
  id, title: `Task ${id}`, completed: false, priority, statusRole, repeating: 'never',
  assigneeId: 'u1', creatorId: 'u1', lists: [inList], listIds: [inList.id],
  createdAt: new Date(0), updatedAt: new Date(0),
}) as unknown as Task

// `low` is in Ready with the others and fails the priority filter.
const tasks = [
  task('r1', web, 'ready'),
  task('low', web, 'ready', 0),
  task('r2', web, 'ready'),
  task('r3', web, 'ready'),
  task('d1', web, 'doing'),
  task('i1', ios, 'ready'),
]

const BOARDS = [
  ['grouped', {}],
  ['flat', { sortBy: 'priority' }],
  ['filtered grouped', { filterPriority: '3' }],
  ['filtered flat', { sortBy: 'priority', filterPriority: '3' }],
] as const

const clicked = vi.fn<(taskId: string, modifiers?: ClickModifiers) => void>()

/** The controller's side: it turns a card's click into a selection gesture (useTaskManagerController). */
function Harness() {
  const [focusId, setFocusId] = useState('')
  const selection = useBulkSelection({ focusId, setFocusId, tasks, filteredTasks: tasks })
  return (
    <BulkSelectionProvider ids={selection.selectedIds}>
      <ProjectBoard
        projectId="p1"
        projectName="Astrid"
        lists={[web, ios]}
        allTasks={tasks}
        currentUser={me}
        selectedTaskId={focusId}
        onUpdateTask={vi.fn()}
        onCreateTask={vi.fn(async () => null)}
        onOpenTask={(taskId, _card, modifiers) => {
          clicked(taskId, modifiers)
          const extending = modifiers?.shiftKey || modifiers?.metaKey || modifiers?.ctrlKey
          if (!extending) setFocusId(taskId)
          else void selection.gesture({ kind: modifiers.shiftKey ? 'extend' : 'toggle', id: taskId }, modifiers.displayedIds, modifiers.visibleIds)
        }}
      />
    </BulkSelectionProvider>
  )
}

const cards = () => Array.from(document.querySelectorAll<HTMLElement>('.board-card'))
const card = (id: string) => cards().find(element => element.dataset.taskId === id)!
const selected = () => cards().filter(element => element.classList.contains('task-row-selected')).map(element => element.dataset.taskId).sort()

async function openBoard(view: Record<string, unknown>) {
  api.apiGet.mockResolvedValue({ ok: true, json: async () => ({ listIds: null, view }) } as Response)
  render(<Harness />)
  await screen.findByTestId(view.sortBy ? 'project-board-flat' : 'project-board-row-web')
  await waitFor(() => expect(Boolean(card('low'))).toBe(!view.filterPriority))
}

/** What a click on this card tells the selection about its column and board. */
function scopeOf(id: string) {
  clicked.mockClear()
  fireEvent.click(card(id))
  return clicked.mock.calls[0][1]!
}

beforeEach(() => {
  clicked.mockClear()
  setProjectViewCore(core.runJson)
  resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'selection' })
})
afterEach(() => {
  setProjectViewCore(null)
  resetBrowserCoreRulesForTests()
})

describe.each(BOARDS)('ADEV-1470: selecting on the %s project board', (_name, view) => {
  const filtered = 'filterPriority' in view

  it('Shift+click selects the cards between, in that column only', async () => {
    await openBoard(view)
    fireEvent.click(card('r1'))
    await waitFor(() => expect(selected()).toEqual(['r1']))
    fireEvent.click(card('r3'), { shiftKey: true })
    const column = scopeColumn()
    const between = column.slice(column.indexOf('r1'), column.indexOf('r3') + 1)
    await waitFor(() => expect(selected()).toEqual([...between].sort()))
    expect(between).toContain('r2')
    expect(selected()).not.toContain('d1')
    expect(column.includes('low')).toBe(!filtered)
  })

  it.each([['Cmd', { metaKey: true }], ['Ctrl', { ctrlKey: true }]])('%s+click adds a card from another column, and takes it out again', async (_key, modifier) => {
    await openBoard(view)
    fireEvent.click(card('r1'))
    await waitFor(() => expect(selected()).toEqual(['r1']))
    fireEvent.click(card('d1'), modifier)
    await waitFor(() => expect(selected()).toEqual(['d1', 'r1']))
    fireEvent.click(card('i1'), modifier)
    await waitFor(() => expect(selected()).toEqual(['d1', 'i1', 'r1']))
    fireEvent.click(card('d1'), modifier)
    await waitFor(() => expect(selected()).toEqual(['i1', 'r1']))
  })

  it('cards share one list of ids per column and one per board', async () => {
    // A board that only records clicks, so every card is read from the same render.
    api.apiGet.mockResolvedValue({ ok: true, json: async () => ({ listIds: null, view }) } as Response)
    render(
      <ProjectBoard
        projectId="p1"
        projectName="Astrid"
        lists={[web, ios]}
        allTasks={tasks}
        currentUser={me}
        onUpdateTask={vi.fn()}
        onCreateTask={vi.fn(async () => null)}
        onOpenTask={(taskId, _card, modifiers) => clicked(taskId, modifiers)}
      />,
    )
    await screen.findByTestId('sortBy' in view ? 'project-board-flat' : 'project-board-row-web')
    await waitFor(() => expect(Boolean(card('low'))).toBe(!filtered))
    const [first, second, elsewhere] = ['r1', 'r2', 'd1'].map(scopeOf)
    expect(second.displayedIds).toBe(first.displayedIds)
    expect(second.visibleIds).toBe(first.visibleIds)
    expect(elsewhere.visibleIds).toBe(first.visibleIds)
    expect(elsewhere.displayedIds).toEqual(['d1'])
    expect(first.visibleIds).toEqual(tasks.map(each => each.id))
  })
})

/** The column the last click was in, as the card reported it. */
function scopeColumn(): readonly string[] {
  return clicked.mock.calls.at(-1)![1]!.displayedIds!
}
