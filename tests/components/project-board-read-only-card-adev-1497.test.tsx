/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1497 — a project's board can hold a card of a list the person may only view. The board never
 * said so to its cards, so they dragged and offered the options sheet, and the server refused. And
 * a column picked in the sheet moves the card it shows, never the rest of a selection (ADEV-977).
 *
 * Asked of the real astrid-core build vendored in packages/astrid-rules, not a stand-in.
 */
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { Task, TaskList, User } from '@/types/task'

const project = vi.hoisted(() => ({
  id: 'p1', name: 'Astrid', customStates: [], lists: [], ownerId: 'owner',
  members: [{ userId: 'me', role: 'member' }],
}))
vi.mock('@/lib/client-projects', () => ({
  loadProjectsOnce: vi.fn(async () => [project]),
  peekLoadedProjects: vi.fn(() => [project]),
  subscribeLoadedProjects: vi.fn(() => () => {}),
  __clearLoadedProjectsCache: vi.fn(),
}))
const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', () => api)

import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { BulkSelectionProvider } from '@/hooks/task-manager/bulk-selection-context'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { setProjectViewCore } from '@/lib/project-view'
import { PROJECT_BOARD_LIST_DRAG_TYPE } from '@/lib/project-board-list-drag'
import { installTestListPermissionsCore } from '../helpers/list-permissions-core'

const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))
const me = { id: 'me', name: 'Jo', email: 'jo@example.com' } as User
const owner = { id: 'owner', name: 'Sam', email: 'sam@example.com' } as User

const list = (id: string, extra: Partial<TaskList>) => ({
  id, name: id, color: '#000', ownerId: 'owner', owner, privacy: 'PRIVATE', listType: 'regular',
  createdAt: new Date(0), updatedAt: new Date(0), listMembers: [], ...extra,
}) as unknown as TaskList
/** The project's own list: nobody is on it by name, and the project's members may work it. */
const ours = list('ours', { projectId: 'p1' })
/** Another person's list, added to this board as a row, where this person has a read-only seat. */
const viewed = list('viewed', { listMembers: [{ userId: 'me', role: 'viewer' }] as never })

const task = (id: string, inList: TaskList, extra: Partial<Task> = {}) => ({
  id, title: `Task ${id}`, completed: false, priority: 3, repeating: 'never', assigneeId: null, creatorId: 'owner',
  lists: [inList], listIds: [inList.id], createdAt: new Date(0), updatedAt: new Date(0), ...extra,
}) as unknown as Task

/** Finished just now: core's flat view keeps only recent ones, by when the task last changed. */
const finished = () => ({ completed: true, completedAt: new Date(), updatedAt: new Date() }) as Partial<Task>

const onUpdateTask = vi.fn()
const onOpenTask = vi.fn()

const LAYOUTS = [['flat', 'priority'], ['grouped', null]] as const

async function openBoard(sortBy: string | null, tasks: Task[], selected: string[] = []) {
  api.apiGet.mockResolvedValue({ ok: true, json: async () => ({ listIds: ['ours', 'viewed'], view: { sortBy } }) } as Response)
  render(
    <BulkSelectionProvider ids={selected}>
      <ProjectBoard
        projectId="p1" projectName="Astrid" lists={[ours, viewed]} allTasks={tasks} currentUser={me}
        onUpdateTask={onUpdateTask} onOpenTask={onOpenTask} onCreateTask={vi.fn(async () => null)}
      />
    </BulkSelectionProvider>,
  )
  await screen.findByTestId(sortBy ? 'project-board-flat' : 'project-board-row-ours')
  await waitFor(() => expect(card(tasks[0].id)).toBeTruthy())
}

const card = (id: string) => document.querySelector<HTMLElement>(`.board-card[data-task-id="${id}"]`)!
const cell = (sortBy: string | null, listId: string, column: string) =>
  screen.getByTestId(`project-board-cell-${sortBy ? 'flat' : listId}-${column}`)
const drop = (target: HTMLElement, taskId: string) =>
  fireEvent.drop(target, { dataTransfer: { types: ['text/plain'], getData: () => taskId } })

beforeEach(() => {
  onUpdateTask.mockClear()
  onOpenTask.mockClear()
  setProjectViewCore(core.runJson)
})
afterEach(() => {
  setProjectViewCore(null)
  resetBrowserCoreRulesForTests()
  installTestListPermissionsCore()
})

describe.each(LAYOUTS)('ADEV-1497: a card this person cannot move, on the %s project board', (_name, sortBy) => {
  it('neither drags nor drops, offers no options, and still opens', async () => {
    await openBoard(sortBy, [task('theirs', viewed)])
    expect(card('theirs')).toHaveAttribute('draggable', 'false')
    expect(within(card('theirs')).queryAllByRole('button')).toHaveLength(0)
    drop(cell(sortBy, 'viewed', 'ready'), 'theirs')
    expect(onUpdateTask).not.toHaveBeenCalled()
    fireEvent.click(card('theirs'))
    expect(onOpenTask).toHaveBeenCalledWith('theirs', expect.anything(), expect.anything())
  })

  it('a finished one is not reopened by its checkbox', async () => {
    await openBoard(sortBy, [task('theirs', viewed, finished())])
    fireEvent.click(within(card('theirs')).getByRole('checkbox'))
    expect(onUpdateTask).not.toHaveBeenCalled()
    expect(screen.queryByRole('group', { name: 'Board state' })).toBeNull()
  })

  it.each([
    ["of the project's own list, by a project member", task('t', ours)],
    ['they made, wherever it is', task('t', viewed, { creatorId: 'me' })],
    ['assigned to them, wherever it is', task('t', viewed, { assigneeId: 'me' })],
  ])('a card %s still moves', async (_case, movable) => {
    await openBoard(sortBy, [movable])
    expect(card('t')).toHaveAttribute('draggable', 'true')
    drop(cell(sortBy, movable.lists![0].id, 'ready'), 't')
    expect(onUpdateTask).toHaveBeenCalledWith(expect.objectContaining({ id: 't', statusRole: 'ready' }))
  })

  it('a column picked in the sheet moves the card it shows, not the rest of the selection (ADEV-977)', async () => {
    // With core's selection rule loaded, a drop here would carry both cards.
    resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: () => true })
    installTestListPermissionsCore()
    await openBoard(sortBy, [task('a', ours), task('b', ours)], ['a', 'b'])
    fireEvent.click(within(card('a')).getByRole('button', { name: 'Unassigned' }))
    fireEvent.click(within(await screen.findByRole('group', { name: 'Board state' })).getByRole('button', { name: 'Doing' }))
    await waitFor(() => expect(onUpdateTask).toHaveBeenCalled())
    expect(onUpdateTask.mock.calls.map(([moved]) => moved.id)).toEqual(['a'])
  })

  it('a column leaves a list dragged from the sidebar to the board', async () => {
    await openBoard(sortBy, [task('t', ours)])
    const listDrag = { types: [PROJECT_BOARD_LIST_DRAG_TYPE, 'text/plain'], getData: () => 't', dropEffect: 'none' }
    fireEvent.drop(cell(sortBy, 'ours', 'ready'), { dataTransfer: listDrag })
    expect(onUpdateTask).not.toHaveBeenCalled()
  })

  it('its columns are marked, so open details follow a card that changes column (ADEV-177, ADEV-1499)', async () => {
    await openBoard(sortBy, [task('t', ours, { statusRole: 'ready' })])
    expect(card('t').closest('[data-column-index]')).toBe(cell(sortBy, 'ours', 'ready'))
  })
})

describe('ADEV-1497: the flat project board', () => {
  it("saves the task's own lists, not the chips it draws", async () => {
    const both = task('t', ours, { lists: [ours, { ...viewed, id: 'hidden' }] })
    await openBoard('priority', [both])
    fireEvent.click(within(card('t')).getByRole('button', { name: 'Unassigned' }))
    fireEvent.click(await screen.findByTestId('task-options-complete'))
    expect(onUpdateTask).toHaveBeenCalledWith(expect.objectContaining({
      completed: true,
      lists: expect.arrayContaining([expect.objectContaining({ id: 'hidden' })]),
    }))
  })
})
