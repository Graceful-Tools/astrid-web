/**
 * ADEV-1747 — "Assigned by" reads who gave a task, not who made it. The rule is astrid-core's
 * (ADEV-1742): packages/astrid-rules/fixtures/assigned-by-filter.json is generated there and vendored
 * at the pinned revision. Every case is replayed through the browser build, and the list cases
 * through web's own matchers, with core loaded and before it has.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { coreOrderedIds } from '@/lib/core-rules/rows-core'
import { applySavedListViewFilters } from '@/lib/list-view-filters'
import { filterMyTasks } from '@/lib/my-tasks-filters'
import { myTasksView, MY_TASKS_DEFAULTS } from '@/lib/my-tasks-preferences'
import { NO_SAVED_VIEW, setProjectViewCore } from '@/lib/project-view'
import { filterProjectViewTasks } from '@/lib/project-view-filters'
import { getSavedFilterTaskCount } from '@/lib/task-manager-utils'
import { applyVirtualListFilter } from '@/lib/virtual-list-utils'
import type { Task, TaskList } from '@/types/task'

const root = process.cwd()
glue.initSync({ module: readFileSync(join(root, 'packages/astrid-rules/web/astrid_rules_wasm_bg.wasm')) })

interface RowsCase {
  name: string
  request: { kind: string; currentUserId: string | null; list: Partial<TaskList>; tasks: Task[] }
  answer: { ok: boolean; value: { ids: string[] } }
}
const { cases } = JSON.parse(readFileSync(join(root, 'packages/astrid-rules/fixtures/assigned-by-filter.json'), 'utf8')) as { cases: RowsCase[] }
const rows = cases.filter(c => c.request.kind === 'rows')
const named = (list: RowsCase[]) => list.map(c => [c.name, c] as const)
const ids = (tasks: Task[]) => tasks.map(task => task.id).sort()
const notMe = rows.find(c => c.name.endsWith('not-me-has-what-an-agent-handed-back'))!
const DOORS = [['core loaded', glue.runJson], ['core not loaded', null]] as const

beforeEach(() => { vi.setSystemTime(new Date('2026-11-12T12:00:00.000Z')) })
afterEach(() => {
  setProjectViewCore(null)
  vi.useRealTimers()
})

describe('ADEV-1747 "Assigned by" is who gave the task (assigned-by-filter.json)', () => {
  it('has list cases to replay', () => expect(rows.length).toBeGreaterThan(4))

  it.each(named(cases))('core answers %s', (_name, c) => {
    expect(JSON.parse(glue.runJson(JSON.stringify(c.request)))).toEqual(c.answer)
  })

  it.each(named(rows))('a saved filter shows and counts %s', (_name, { request, answer }) => {
    const filter = { ...request.list, isVirtual: true } as TaskList
    const me = request.currentUserId ?? ''
    expect(ids(applyVirtualListFilter(request.tasks, filter, me))).toEqual([...answer.value.ids].sort())
    expect(getSavedFilterTaskCount(request.tasks, filter, me)).toBe(answer.value.ids.length)
  })

  describe.each(DOORS)('%s', (_when, door) => {
    it('a list, My Tasks and a project all show what an agent handed back', () => {
      setProjectViewCore(door)
      const { tasks } = notMe.request
      const expected = [...notMe.answer.value.ids].sort()
      expect(ids(applySavedListViewFilters(tasks, { assignedBy: 'not_current_user' }, 'me'))).toEqual(expected)

      const mine = tasks.filter(task => task.assigneeId === 'me')
      const view = { ...myTasksView(MY_TASKS_DEFAULTS), filterAssignedBy: 'not_current_user' }
      expect(ids(filterMyTasks(mine, view, 'me'))).toEqual(expected)

      const list = { id: 'web', name: 'Web', projectId: 'p1' } as TaskList
      expect(ids(filterProjectViewTasks({
        projectId: 'p1',
        savedListIds: null,
        lists: [list],
        tasks: tasks.map(task => ({ ...task, lists: [list], listIds: ['web'] })),
        saved: { ...NO_SAVED_VIEW, filterAssignedBy: 'not_current_user' },
        customStates: null,
        currentUserId: 'me',
        wide: true,
      }))).toEqual(expected)
    })
  })

  it('"I\'ve Assigned" keeps a task an agent picked up, with its filters saved or not', () => {
    const { tasks } = notMe.request
    const expected = ['b-picked-up-by-an-agent', 'c-anns-i-gave-away']
    const saved = { id: 'f', isVirtual: true, virtualListType: 'assigned' } as TaskList
    expect(ids(applyVirtualListFilter(tasks, saved, 'me'))).toEqual(expected)
    expect(ids(applyVirtualListFilter(
      tasks, { ...saved, filterAssignee: 'not_current_user', filterAssignedBy: 'current_user' } as TaskList, 'me',
    ))).toEqual(expected)
    expect(getSavedFilterTaskCount(tasks, saved, 'me')).toBe(2)
  })

  it('core orders a list by the same rule web filtered it by', () => {
    const shown = notMe.request.tasks.filter(task => notMe.answer.value.ids.includes(task.id))
    const ordered = coreOrderedIds({
      runJson: glue.runJson,
      view: {
        kind: 'list',
        list: { id: 'l', filterAssignedBy: 'not_current_user' } as TaskList,
        completion: 'all',
        sortBy: 'auto',
        filters: { filterPriority: null, filterAssignee: null, filterDueDate: null },
      },
      candidates: shown,
      currentUserId: 'me',
      now: new Date(),
    })
    expect([...(ordered ?? [])].sort()).toEqual(ids(shown))
  })
})
