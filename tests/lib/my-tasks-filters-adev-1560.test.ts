/**
 * ADEV-1560: My Tasks applies the four filters it gained from a list (Assigned By, Board State,
 * Repeating, List Membership). astrid-core decides, asked of the committed browser build itself;
 * before it has loaded the stand-in must keep the same tasks.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { filterMyTasks } from '@/lib/my-tasks-filters'
import { MY_TASKS_DEFAULTS, myTasksPatch, myTasksView, type MyTasksPreferences } from '@/lib/my-tasks-preferences'
import { setProjectViewCore } from '@/lib/project-view'
import { useFilterState } from '@/hooks/useFilterState'
import type { Task } from '@/types/task'
import { buildTask, buildTaskList } from '../fixtures/domain'

const prefs = vi.hoisted(() => ({ current: {} as Record<string, unknown> }))
vi.mock('@/hooks/useMyTasksPreferences', async () => {
  const { MY_TASKS_DEFAULTS: defaults, myTasksView: view } = await import('@/lib/my-tasks-preferences')
  return {
    useMyTasksPreferences: () => ({
      filters: { priority: [], assignee: [], dueDate: 'all', completion: 'default', sortBy: 'auto', manualSortOrder: [] },
      view: view({ ...defaults, ...prefs.current }),
      setView: () => {},
      setters: {},
      isFiltered: false,
      hasActiveFilters: false,
      clearAllFilters: () => {},
    }),
  }
})

glue.initSync({ module: readFileSync(join(process.cwd(), 'packages/astrid-rules/web/astrid_rules_wasm_bg.wasm')) })

const ME = 'me'
const home = buildTaskList({ id: 'home', name: 'Home', ownerId: ME })
const TASKS: Task[] = [
  buildTask({ id: 'plain', assigneeId: ME, creatorId: ME, repeating: 'never', lists: [] }),
  buildTask({ id: 'given', assigneeId: ME, creatorId: 'sam', repeating: 'daily', statusRole: 'waiting', lists: [home] }),
  buildTask({ id: 'weekly', assigneeId: ME, creatorId: ME, repeating: 'weekly', statusRole: 'doing', lists: [home] }),
]

const CASES: [Partial<MyTasksPreferences>, string[]][] = [
  [{ filterAssignedBy: 'current_user' }, ['plain', 'weekly']],
  [{ filterAssignedBy: 'not_current_user' }, ['given']],
  [{ filterAssignedBy: 'sam' }, ['given']],
  [{ filterHiddenStatuses: 'waiting,doing' }, ['plain']],
  [{ filterHiddenStatuses: '__inbox__' }, ['given', 'weekly']],
  [{ filterRepeating: 'daily' }, ['given']],
  [{ filterRepeating: 'not_repeating' }, ['plain']],
  [{ filterInLists: 'in_list' }, ['given', 'weekly']],
  [{ filterInLists: 'not_in_list' }, ['plain']],
  [{ filterInLists: 'list:home' }, ['given', 'weekly']],
  [{ filterInLists: 'list:home', filterRepeating: 'weekly' }, ['weekly']],
  [{ filterRepeating: 'all', filterInLists: 'dont_filter', filterHiddenStatuses: '' }, ['plain', 'given', 'weekly']],
]

afterEach(() => {
  setProjectViewCore(null)
  prefs.current = {}
})

describe('ADEV-1560: the filters My Tasks shares with a list', () => {
  const kept = (saved: Partial<MyTasksPreferences>) => filterMyTasks(TASKS, myTasksView(saved), ME).map(task => task.id)

  it.each(CASES)('core: %o keeps %o', (saved, expected) => {
    const answers: boolean[] = []
    setProjectViewCore(request => {
      const reply = glue.runJson(request)
      answers.push(JSON.parse(reply).ok)
      return reply
    })
    expect(kept(saved)).toEqual(expected)
    // A refusal would fall back and could pass by accident.
    expect(answers.every(Boolean)).toBe(true)
  })

  it.each(CASES)('before core has loaded: %o keeps %o', (saved, expected) => {
    expect(kept(saved)).toEqual(expected)
  })

  it.each(CASES)('the My Tasks list draws them, called as the task manager calls it: %o keeps %o', (saved, expected) => {
    prefs.current = saved
    const { result } = renderHook(() => useFilterState({ selectedListId: 'my-tasks', currentUserId: ME }))
    const shown = result.current.applyFiltersToTasks(TASKS, ME, [home], true)
    expect(shown.map(task => task.id).sort()).toEqual([...expected].sort())
  })
})

describe('ADEV-1560: the preferences as the rows show and save them', () => {
  it('an account that never saved the new filters shows them off', () => {
    expect(myTasksView({ filterPriority: [], sortBy: 'auto' })).toMatchObject({
      sortBy: 'auto', filterPriority: 'all', filterCompletion: 'default',
      filterAssignedBy: 'all', filterHiddenStatuses: '', filterRepeating: 'all', filterInLists: 'dont_filter',
    })
  })

  it('priority is a list of numbers when saved and one value in the row', () => {
    expect(myTasksView({ ...MY_TASKS_DEFAULTS, filterPriority: [0] }).filterPriority).toBe('0')
    expect(myTasksPatch({ filterPriority: '0' })).toEqual({ filterPriority: [0] })
    expect(myTasksPatch({ filterPriority: 'all' })).toEqual({ filterPriority: [] })
  })

  it('a change saves only what changed', () => {
    expect(myTasksPatch({ filterRepeating: 'daily' })).toEqual({ filterRepeating: 'daily' })
  })
})
