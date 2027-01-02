/**
 * ADEV-1714: a list's Assignee filter "Not me (others)" hides your own tasks, in the list view and on
 * its board. It was saved and shown as picked, and read as "no filter". As in astrid-core's rows,
 * a task nobody is assigned to is hidden as well. The project: tests/components/project-filters-adev-1442.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import * as glue from '@/packages/astrid-rules/web/astrid_rules_wasm.js'
import { useFilterState } from '@/hooks/useFilterState'
import { applyBoardLiveFilters, type BoardLiveFilters } from '@/lib/board-live-filters'
import { applyVirtualListFilter } from '@/lib/virtual-list-utils'
import type { Task, TaskList } from '@/types/task'
import { buildTask, buildTaskList, buildUser } from '../fixtures/domain'

vi.mock('@/hooks/useMyTasksPreferences', () => ({
  useMyTasksPreferences: () => ({ filters: {}, setters: {}, hasActiveFilters: false, clearAllFilters: vi.fn() }),
}))

glue.initSync({
  module: readFileSync(path.join(process.cwd(), 'packages/astrid-rules/web/astrid_rules_wasm_bg.wasm')),
})

const NOW = new Date('2026-01-10T12:00:00Z')
const createdAt = new Date('2026-01-01T00:00:00Z')
const list = { ...buildTaskList({ id: 'home', name: 'Home', ownerId: 'me' }), filterAssignee: 'not_current_user' } as TaskList
const task = (id: string, assignee: Partial<Task>) => buildTask({ id, creatorId: 'me', lists: [list], createdAt, ...assignee })
const tasks = [
  task('mine', { assigneeId: 'me' }),
  task('anns', { assigneeId: 'ann' }),
  task('anns-nested', { assigneeId: undefined, assignee: buildUser({ id: 'ann' }) }),
  task('nobodys', { assigneeId: null, assignee: null }),
  task('nobodys-absent', { assigneeId: undefined, assignee: undefined }),
]
const OTHERS = ['anns', 'anns-nested']

const ids = (shown: Task[]) => shown.map(t => t.id).sort()
const render = () =>
  renderHook(() => useFilterState({ selectedListId: 'home', currentList: list, currentUserId: 'me' })).result

describe('a list\'s "Not me (others)" filter (ADEV-1714)', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterEach(() => vi.useRealTimers())

  it('the list view shows only what others are assigned', () => {
    expect(ids(render().current.applyFiltersToTasks(tasks, 'me', [list], true))).toEqual(OTHERS)
  })

  it('so does the list\'s board', () => {
    expect(ids(applyBoardLiveFilters(tasks, render().current.filters as BoardLiveFilters, 'me'))).toEqual(OTHERS)
  })

  it('so does a saved view', () => {
    expect(ids(applyVirtualListFilter(tasks, { ...list, isVirtual: true } as TaskList, 'me'))).toEqual(OTHERS)
  })

  it('astrid-core keeps the same tasks', () => {
    const reply = JSON.parse(glue.runJson(JSON.stringify({
      kind: 'rows', tasks, list, currentUserId: 'me', idsOnly: true, now: NOW.toISOString(), utcOffsetMinutes: 0,
    })))
    expect([...reply.value.ids].sort()).toEqual(OTHERS)
  })

  it('counts as a filter, and Clear returns to it after an in-session choice', () => {
    const state = render()
    expect(state.current.isFiltered).toBe(true)
    act(() => state.current.setAssignee([]))
    expect(state.current.applyFiltersToTasks(tasks, 'me', [list], true)).toHaveLength(tasks.length)
    act(() => state.current.clearAllFilters())
    expect(ids(state.current.applyFiltersToTasks(tasks, 'me', [list], true))).toEqual(OTHERS)
  })
})
