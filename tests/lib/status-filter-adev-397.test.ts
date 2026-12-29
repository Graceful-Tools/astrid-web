import { describe, it, expect } from 'vitest'
import {
  formatHiddenStatuses,
  matchesStatusFilter,
  parseHiddenStatuses,
  toggleHiddenStatus,
} from '@/lib/status-filter'
import { applyBoardLiveFilters } from '@/lib/board-live-filters'
import { DONE_COLUMN_ID, INBOX_COLUMN_ID } from '@/lib/task-status'
import type { Task } from '@/types/task'

describe('board state filter (ADEV-397)', () => {
  it('shows everything when nothing is hidden', () => {
    expect(matchesStatusFilter({ statusRole: 'waiting' }, [])).toBe(true)
  })

  it('hides Waiting and Done but keeps the rest', () => {
    const hidden = ['waiting', DONE_COLUMN_ID]
    expect(matchesStatusFilter({ statusRole: 'waiting' }, hidden)).toBe(false)
    expect(matchesStatusFilter({ completed: true }, hidden)).toBe(false)
    expect(matchesStatusFilter({ statusRole: 'doing' }, hidden)).toBe(true)
    expect(matchesStatusFilter({}, hidden)).toBe(true)
  })

  it('reads a task with no state as Inbox, and a custom state by its role', () => {
    expect(matchesStatusFilter({}, [INBOX_COLUMN_ID])).toBe(false)
    expect(matchesStatusFilter({ statusRole: 'in-review' }, ['in-review'])).toBe(false)
    expect(matchesStatusFilter({ statusRole: 'in-review' }, ['waiting'])).toBe(true)
  })

  it('round-trips the stored preference and tolerates junk', () => {
    expect(formatHiddenStatuses(['waiting', DONE_COLUMN_ID, 'waiting'])).toBe('waiting,__done__')
    expect(formatHiddenStatuses([])).toBeNull()
    expect(parseHiddenStatuses('waiting, __done__,,')).toEqual(['waiting', '__done__'])
    expect(parseHiddenStatuses(null)).toEqual([])
    expect(parseHiddenStatuses(undefined)).toEqual([])
  })

  it('ADEV-1450: reads the board\'s own ids, which web used to save, as Inbox and Done', () => {
    const hidden = parseHiddenStatuses('__virtual_inbox__,doing,__virtual_done__')
    expect(hidden).toEqual([INBOX_COLUMN_ID, 'doing', DONE_COLUMN_ID])
    expect(matchesStatusFilter({ completed: true }, hidden)).toBe(false)
    expect(matchesStatusFilter({}, hidden)).toBe(false)
  })

  it('hides the same states on the board', () => {
    const tasks = [
      { id: 'a', statusRole: 'waiting' },
      { id: 'b', statusRole: 'doing' },
      { id: 'c', completed: true },
    ] as unknown as Task[]
    const shown = applyBoardLiveFilters(tasks, {
      priority: [],
      assignee: [],
      dueDate: 'all',
      hiddenStatuses: ['waiting', DONE_COLUMN_ID],
    })
    expect(shown.map(task => task.id)).toEqual(['b'])
  })

  it('toggles a column in and out', () => {
    expect(toggleHiddenStatus([], 'waiting')).toEqual(['waiting'])
    expect(toggleHiddenStatus(['waiting', 'doing'], 'waiting')).toEqual(['doing'])
  })
})
