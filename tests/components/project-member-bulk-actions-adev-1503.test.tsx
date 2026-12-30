/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1503: a project member with no seat of their own on the project's list selected several cards
 * and dragged one, and none moved. The check read the task's bare copy of its list, which does not
 * say who is in the project. The bulk shortcuts asked the same way.
 *
 * Asked of the real astrid-core build vendored in packages/astrid-rules, not a stand-in.
 */
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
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
const toast = vi.hoisted(() => vi.fn())
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }))

import { ProjectBoard } from '@/components/projects/ProjectBoard'
import { ProjectStatusBoard } from '@/components/project-status-board'
import { BulkSelectionProvider } from '@/hooks/task-manager/bulk-selection-context'
import { useBulkEditing, type UseBulkEditingProps } from '@/hooks/task-manager/useBulkEditing'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { setProjectViewCore } from '@/lib/project-view'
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
/** On a project this person is not in, with a read-only seat on the list. */
const viewed = list('viewed', { projectId: 'p2', listMembers: [{ userId: 'me', role: 'viewer' }] as never })

/** As the API sends it: a task's own copy of its list names neither the project nor the privacy. */
const task = (id: string, on: TaskList) => ({
  id, title: `Task ${id}`, completed: false, priority: 3, repeating: 'never', assigneeId: null, creatorId: 'owner',
  lists: [{ id: on.id, name: on.name, color: on.color, ownerId: on.ownerId, listMembers: on.listMembers }],
  listIds: [on.id], createdAt: new Date(0), updatedAt: new Date(0),
}) as unknown as Task

const onUpdateTask = vi.fn()
const movedIds = () => onUpdateTask.mock.calls.map(([moved]) => moved.id)
const drop = (target: HTMLElement, taskId: string) =>
  fireEvent.drop(target, { dataTransfer: { types: ['text/plain'], getData: () => taskId } })

beforeEach(() => {
  onUpdateTask.mockClear()
  toast.mockClear()
  resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: () => true })
  installTestListPermissionsCore()
  setProjectViewCore(core.runJson)
})
afterEach(() => {
  setProjectViewCore(null)
  resetBrowserCoreRulesForTests()
  installTestListPermissionsCore()
})

function openListBoard(on: TaskList) {
  render(
    <BulkSelectionProvider ids={['a', 'b']}>
      <ProjectStatusBoard
        allTasks={[task('a', on), task('b', on)]} lists={[on]} selectedListId={on.id} currentUser={me}
        onUpdateTask={onUpdateTask} onCreateTask={async () => null}
      />
    </BulkSelectionProvider>,
  )
  return screen.getByTestId('status-column-ready')
}

async function openProjectBoard(sortBy: string | null, on: TaskList) {
  api.apiGet.mockResolvedValue({ ok: true, json: async () => ({ listIds: [on.id], view: { sortBy } }) } as Response)
  render(
    <BulkSelectionProvider ids={['a', 'b']}>
      <ProjectBoard
        projectId="p1" projectName="Astrid" lists={[ours, viewed]} allTasks={[task('a', on), task('b', on)]} currentUser={me}
        onUpdateTask={onUpdateTask} onOpenTask={vi.fn()} onCreateTask={vi.fn(async () => null)}
      />
    </BulkSelectionProvider>,
  )
  const cell = await screen.findByTestId(`project-board-cell-${sortBy ? 'flat' : on.id}-ready`)
  await waitFor(() => expect(document.querySelector('.board-card[data-task-id="a"]')).toBeTruthy())
  return cell
}

describe('ADEV-1503: dragging one of two selected cards', () => {
  it("moves both on a list's board, for a project member with no seat on the list", async () => {
    drop(openListBoard(ours), 'a')
    await waitFor(() => expect(movedIds()).toEqual(['a', 'b']))
    expect(toast).not.toHaveBeenCalled()
  })

  it.each([['flat', 'priority'], ['grouped', null]] as const)('moves both on the %s project board', async (_name, sortBy) => {
    drop(await openProjectBoard(sortBy, ours), 'a')
    await waitFor(() => expect(movedIds()).toEqual(['a', 'b']))
    expect(toast).not.toHaveBeenCalled()
  })

  it("moves none on a list's board for a read-only seat, and says so", async () => {
    drop(openListBoard(viewed), 'a')
    await waitFor(() => expect(toast).toHaveBeenCalledTimes(1))
    expect(onUpdateTask).not.toHaveBeenCalled()
  })

  it.each([['flat', 'priority'], ['grouped', null]] as const)('moves none on the %s project board for a read-only seat', async (_name, sortBy) => {
    drop(await openProjectBoard(sortBy, viewed), 'a')
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)) })
    expect(onUpdateTask).not.toHaveBeenCalled()
  })
})

describe('ADEV-1503: the bulk shortcuts', () => {
  const setPriorityOn = async (on: TaskList) => {
    const updateTask = vi.fn()
    const { result } = renderHook(() => useBulkEditing({
      selection: { selectedIds: ['a', 'b'], isMultiple: true, gesture: vi.fn(async () => null) } as unknown as UseBulkEditingProps['selection'],
      selectedTaskId: 'a', tasks: [task('a', on), task('b', on)], lists: [on], selectedListId: on.id, user: me,
      updateTask, deleteTask: vi.fn(), operations: { current: null } as UseBulkEditingProps['operations'],
      setTasks: vi.fn(), carriedListDropRef: { current: null },
    }))
    await act(async () => { await result.current.actions.run({ kind: 'setPriority', priority: 1 }) })
    return updateTask.mock.calls.map(([changed]) => changed.id)
  }

  it('reach every selected task for a project member with no seat on the list', async () => {
    expect(await setPriorityOn(ours)).toEqual(['a', 'b'])
  })

  it('reach none for a read-only seat', async () => {
    expect(await setPriorityOn(viewed)).toEqual([])
  })
})
