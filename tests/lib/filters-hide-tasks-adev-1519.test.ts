/**
 * ADEV-1519: core's `filtered` means tasks are hidden, not that a filter is on, so "No matching
 * tasks!" is said only when turning the filters off would show some.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { filtersHideTasks } from '@/lib/filters-hide-tasks'
import type { Task, TaskList } from '@/types/task'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-30T12:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

const home = { id: 'home', name: 'Home', ownerId: 'me' } as TaskList
const today = {
  id: 'saved-today', name: 'Today', ownerId: 'me', isVirtual: true, virtualListType: 'today',
  filterDueDate: 'today', filterAssignee: 'current_user', filterCompletion: 'default',
} as TaskList
const task = (extra: Partial<Task> = {}) => ({
  id: 't', title: 'Buy milk', completed: false, priority: 1, assigneeId: 'me', creatorId: 'me', lists: [home], ...extra,
}) as Task
const doneLongAgo = task({ completed: true, completedAt: new Date('2026-01-01'), updatedAt: new Date('2026-01-01') })

const hides = (tasks: Task[], extra: Partial<Parameters<typeof filtersHideTasks>[0]> = {}) =>
  filtersHideTasks({ tasks, selectedListId: 'home', list: home, userId: 'me', completion: 'default', ...extra })

describe('whether the filters hide tasks (ADEV-1519)', () => {
  it('yes when the list has an open task', () => {
    expect(hides([task()])).toBe(true)
  })

  it('no when the list has none, though another list does', () => {
    expect(hides([task({ lists: [{ ...home, id: 'work' }] })])).toBe(false)
  })

  it('no when all that is left was done long ago: the list would not show it anyway', () => {
    expect(hides([doneLongAgo])).toBe(false)
  })

  it('yes for a task done long ago that the completion filter does show', () => {
    expect(hides([doneLongAgo], { completion: 'all' })).toBe(true)
  })

  it('no for a subtask alone, which is never a row of its own', () => {
    expect(hides([task({ parentTaskId: 'p' })])).toBe(false)
  })

  it('in My Tasks, yes for a task of mine and no for somebody else’s', () => {
    const mine = { selectedListId: 'my-tasks', list: undefined }
    expect(hides([task()], mine)).toBe(true)
    expect(hides([task({ assigneeId: 'other' })], mine)).toBe(false)
  })

  it('no for the filters a saved view is made of: Today with nothing due is empty', () => {
    expect(hides([task()], { selectedListId: today.id, list: today })).toBe(false)
  })
})
