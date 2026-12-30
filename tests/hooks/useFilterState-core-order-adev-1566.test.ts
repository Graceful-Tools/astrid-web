/**
 * ADEV-1566 — the list view draws core's order. `useTaskManagerController` scopes the tasks itself
 * and passes `skipListFiltering = true`, and with that flag core's `rows` was never asked, so ties
 * fell in whatever order the tasks arrived in. These call the hook as the controller does.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { useFilterState } from '@/hooks/useFilterState'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import * as rowsCore from '@/lib/core-rules/rows-core'
import type { Task, TaskList } from '@/types/task'
import { buildTask, buildTaskList } from '../fixtures/domain'

const NO_VIEW_FILTERS = vi.hoisted(() => ({
  filterAssignedBy: 'all', filterHiddenStatuses: '', filterRepeating: 'all', filterInLists: 'dont_filter',
}))
const myTasks = vi.hoisted(() => ({ view: {} as Record<string, string> }))
vi.mock('@/hooks/useMyTasksPreferences', () => ({
  useMyTasksPreferences: () => ({
    filters: { priority: [], assignee: [], dueDate: 'all', completion: 'default', sortBy: 'priority', manualSortOrder: [] },
    view: { ...NO_VIEW_FILTERS, ...myTasks.view },
    setters: {},
    hasActiveFilters: false,
    clearAllFilters: vi.fn(),
    isLoading: false,
  }),
}))

glue.initSync({ module: readFileSync(path.join(process.cwd(), 'packages/astrid-rules/web/astrid_rules_wasm_bg.wasm')) })

const runJson = vi.fn((request: string) => glue.runJson(request))
const requests = () => runJson.mock.calls.map(([request]) => JSON.parse(request))

const listOf = (overrides: Partial<TaskList> = {}) =>
  buildTaskList({ id: 'list-1', name: 'List 1', ownerId: 'user-1', sortBy: 'priority', ...overrides })

/** Same priority, no due date: the priority sort cannot tell them apart. Core puts the newest first. */
const tied = (list: TaskList): Task[] =>
  [1, 3, 2].map((day) =>
    buildTask({
      id: `day-${day}`,
      title: `Day ${day}`,
      priority: 2,
      assigneeId: 'user-1',
      createdAt: new Date(`2026-01-0${day}T00:00:00Z`),
      lists: [list],
    }),
  )

const shownBy = (hook: ReturnType<typeof useFilterState>, tasks: Task[], list: TaskList) =>
  hook.applyFiltersToTasks(tasks, 'user-1', [list], true, false, false).map((task) => task.id)

const NEWEST_FIRST = ['day-3', 'day-2', 'day-1']
const AS_GIVEN = ['day-1', 'day-3', 'day-2']

describe('ADEV-1566: a list the caller already scoped is drawn in core order', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-10T12:00:00Z'))
    runJson.mockClear()
    resetBrowserCoreRulesForTests({ runJson, answers: (kind) => kind === 'rows' }, { rows: rowsCore })
  })
  afterEach(() => {
    myTasks.view = {}
    vi.useRealTimers()
    resetBrowserCoreRulesForTests()
  })

  it('breaks ties in a named list as core does', () => {
    const list = listOf()
    const { result } = renderHook(() => useFilterState({ selectedListId: list.id, currentList: list }))
    expect(shownBy(result.current, tied(list), list)).toEqual(NEWEST_FIRST)
  })

  it('breaks ties in My Tasks as core does', () => {
    const list = listOf()
    const { result } = renderHook(() => useFilterState({ selectedListId: 'my-tasks', currentUserId: 'user-1' }))
    expect(shownBy(result.current, tied(list), list)).toEqual(NEWEST_FIRST)
  })

  it("orders what My Tasks' own filters kept (ADEV-1560)", () => {
    myTasks.view = { filterRepeating: 'daily' }
    const list = listOf()
    const daily = tied(list).map((task) => ({ ...task, repeating: 'daily' as const }))
    const once = buildTask({ id: 'once', priority: 2, assigneeId: 'user-1', repeating: 'never', lists: [list] })
    const { result } = renderHook(() => useFilterState({ selectedListId: 'my-tasks', currentUserId: 'user-1' }))
    expect(shownBy(result.current, [once, ...daily], list)).toEqual(NEWEST_FIRST)
  })

  it('asks core about the tasks the filters kept, and no others', () => {
    const list = listOf({ filterPriority: '2' })
    const low = buildTask({ id: 'low', priority: 0, lists: [list] })
    const { result } = renderHook(() => useFilterState({ selectedListId: list.id, currentList: list }))
    expect(shownBy(result.current, [low, ...tied(list)], list)).toEqual(NEWEST_FIRST)
    expect(requests()[0].tasks.map((task: Task) => task.id).sort()).toEqual(['day-1', 'day-2', 'day-3'])
  })

  it('sends what the order reads, not the text, comments or lists of every task', () => {
    const list = listOf()
    const heavy = tied(list).map((task) => ({ ...task, description: 'Long text', comments: [{ id: 'c' }] }) as unknown as Task)
    const { result } = renderHook(() => useFilterState({ selectedListId: list.id, currentList: list }))
    expect(shownBy(result.current, heavy, list)).toEqual(NEWEST_FIRST)
    const [request] = requests()
    for (const field of ['description', 'comments', 'lists']) expect(request.tasks[0]).not.toHaveProperty(field)
    expect(request).not.toHaveProperty('lists')
  })

  it('asks once while the tasks stay the same, and again when one changes', () => {
    const list = listOf()
    const tasks = tied(list)
    const { result } = renderHook(() => useFilterState({ selectedListId: list.id, currentList: list }))
    expect(shownBy(result.current, tasks, list)).toEqual(NEWEST_FIRST)
    expect(shownBy(result.current, [...tasks], list)).toEqual(NEWEST_FIRST)
    expect(runJson).toHaveBeenCalledTimes(1)
    const raised = tasks.map((task) => (task.id === 'day-1' ? { ...task, priority: 3 as const } : task))
    expect(shownBy(result.current, raised, list)).toEqual(['day-1', 'day-3', 'day-2'])
    expect(runJson).toHaveBeenCalledTimes(2)
  })

  it('draws a manual order without asking core, which has no ties to break in it', () => {
    const list = listOf({ sortBy: 'manual' })
    const { result } = renderHook(() =>
      useFilterState({ selectedListId: list.id, currentList: list, getManualOrder: () => ['day-2', 'day-1', 'day-3'] }),
    )
    expect(shownBy(result.current, tied(list), list)).toEqual(['day-2', 'day-1', 'day-3'])
    expect(runJson).not.toHaveBeenCalled()
  })

  it('still leaves a live edit and a search to the TypeScript', () => {
    const list = listOf()
    const { result } = renderHook(() => useFilterState({ selectedListId: list.id, currentList: list }))
    act(() => result.current.setPriority([2]))
    expect(shownBy(result.current, tied(list), list)).toEqual(AS_GIVEN)
    act(() => {
      result.current.setPriority([])
      result.current.setSearch('Day')
    })
    result.current.applyFiltersToTasks(tied(list), 'user-1', [list], false, false, true)
    expect(runJson).not.toHaveBeenCalled()
  })
})
