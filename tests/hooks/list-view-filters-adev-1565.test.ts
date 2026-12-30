/**
 * ADEV-1565: a named list applies its saved Assigned By, Repeating and List Membership filters, in
 * the list view and on its board. Sort & Filters offered and saved them and the list never read them.
 *
 * Every case runs twice: on web's own matchers, as before core has loaded, and on core's rule from
 * the browser package.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { useFilterState } from '@/hooks/useFilterState'
import { applyBoardLiveFilters, type BoardLiveFilters } from '@/lib/board-live-filters'
import { setProjectViewCore } from '@/lib/project-view'
import type { Task, TaskList } from '@/types/task'
import { buildTask, buildTaskList } from '../fixtures/domain'

vi.mock('@/hooks/useMyTasksPreferences', () => ({
  useMyTasksPreferences: () => ({ filters: {}, setters: {}, hasActiveFilters: false, clearAllFilters: vi.fn() }),
}))

glue.initSync({
  module: readFileSync(path.join(process.cwd(), 'packages/astrid-rules/web/astrid_rules_wasm_bg.wasm')),
})

const home = buildTaskList({ id: 'home', name: 'Home', ownerId: 'me' })
const other = buildTaskList({ id: 'other', name: 'Other', ownerId: 'me' })
const createdAt = new Date('2026-01-01T00:00:00Z')
const tasks = [
  buildTask({ id: 'once', creatorId: 'me', repeating: 'never', lists: [home], createdAt }),
  buildTask({ id: 'daily', creatorId: 'ann', repeating: 'daily', lists: [home, other], createdAt }),
  buildTask({ id: 'weekly', creatorId: 'ann', repeating: 'weekly', lists: [home], createdAt }),
]

const CASES: Array<[Partial<TaskList>, string[]]> = [
  [{ filterRepeating: 'daily' }, ['daily']],
  [{ filterRepeating: 'not_repeating' }, ['once']],
  [{ filterAssignedBy: 'current_user' }, ['once']],
  [{ filterAssignedBy: 'not_current_user' }, ['daily', 'weekly']],
  [{ filterAssignedBy: 'ann' }, ['daily', 'weekly']],
  [{ filterInLists: 'list:other' }, ['daily']],
  [{ filterInLists: 'not_in_list' }, []],
  [{ filterAssignedBy: 'ann', filterRepeating: 'weekly' }, ['weekly']],
  [{ filterAssignedBy: 'all', filterRepeating: 'all', filterInLists: 'dont_filter' }, ['daily', 'once', 'weekly']],
  [{ filterRepeating: 'a_newer_value', filterInLists: 'a_newer_value' }, ['daily', 'once', 'weekly']],
]

const ids = (shown: Task[]) => shown.map(task => task.id).sort()
const render = (saved: Partial<TaskList>) => {
  const list = { ...home, ...saved } as TaskList
  const { result } = renderHook(() =>
    useFilterState({ selectedListId: 'home', currentList: list, currentUserId: 'me' }),
  )
  return { list, state: result.current }
}
/** What the list's board draws, handed the hook's filters as MainContent does. */
const onBoard = (cards: Task[], saved: Partial<TaskList>) =>
  ids(applyBoardLiveFilters(cards, render(saved).state.filters as BoardLiveFilters, 'me'))

describe.each(['web matchers', 'core'])('a named list\'s saved filters, decided by %s (ADEV-1565)', decider => {
  const runJson = vi.fn(glue.runJson)
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-10T12:00:00Z'))
    runJson.mockClear()
    setProjectViewCore(decider === 'core' ? runJson : null)
  })
  afterEach(() => {
    setProjectViewCore(null)
    vi.useRealTimers()
  })

  it.each(CASES)('the list view, as the controller calls it: %j', (saved, expected) => {
    const { list, state } = render(saved)
    expect(ids(state.applyFiltersToTasks(tasks, 'me', [list, other], true))).toEqual(expected)
  })

  it.each(CASES)('the list\'s board: %j', (saved, expected) => {
    expect(onBoard(tasks, saved)).toEqual(expected)
  })

  it('asks core only when one of them is set, and core answers', () => {
    const plain = render({})
    plain.state.applyFiltersToTasks(tasks, 'me', [plain.list], true)
    expect(runJson).not.toHaveBeenCalled()
    if (decider !== 'core') return
    const daily = render({ filterRepeating: 'daily' })
    daily.state.applyFiltersToTasks(tasks, 'me', [daily.list], true)
    expect(runJson).toHaveBeenCalledTimes(1)
    expect(JSON.parse(runJson.mock.results[0].value as string)).toMatchObject({ ok: true, value: { ids: ['daily'] } })
  })

  it('keeps a finished task and a subtask, which other rules decide on', () => {
    const extra = [
      buildTask({ id: 'done', repeating: 'daily', completed: true, lists: [home], createdAt, updatedAt: createdAt }),
      buildTask({ id: 'part', repeating: 'daily', parentTaskId: 'once', lists: [home], createdAt }),
    ]
    expect(onBoard([...tasks, ...extra], { filterRepeating: 'daily' })).toEqual(['daily', 'done', 'part'])
  })
})

describe('whether a list is filtered (ADEV-1565)', () => {
  it.each([
    [{ filterRepeating: 'daily' }, true],
    [{ filterAssignedBy: 'ann' }, true],
    [{ filterInLists: 'in_list' }, true],
    [{ filterAssignedBy: 'all', filterRepeating: 'all', filterInLists: 'dont_filter' }, false],
    [{}, false],
  ] as Array<[Partial<TaskList>, boolean]>)('%j is filtered: %s', (saved, filtered) => {
    expect(render(saved).state.isFiltered).toBe(filtered)
  })
})
