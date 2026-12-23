/**
 * ADEV-947 — one gate and one column lookup for the task-options sheet.
 *
 * Four surfaces wired the sheet with three gates and three column lookups.
 * These pin the answer each surface gave before, now asked of one function.
 */
import { describe, expect, it } from 'vitest'
import { taskOptionsColumnId, taskOptionsSheetOpens, type TaskOptionsSurface } from '@/lib/task-options-sheet'
import { VIRTUAL_DONE_COLUMN_ID, VIRTUAL_INBOX_COLUMN_ID, type ProjectBoardColumn } from '@/lib/project-status'
import type { Task } from '@/types/task'

const ME = 'me'
const mine = { assigneeId: ME, completed: false }
const theirs = { assigneeId: 'someone', completed: false }
const nobodys = { assigneeId: null, completed: false }

function opens(task: { assigneeId: string | null; completed: boolean }, surface: TaskOptionsSurface) {
  return taskOptionsSheetOpens({ task, currentUserId: ME, surface })
}

describe('taskOptionsSheetOpens (ADEV-947)', () => {
  it('opens for someone else\'s task on every surface', () => {
    for (const surface of ['listRow', 'boardRow', 'boardCard', 'taskDetail'] as const) {
      expect(opens(theirs, surface), surface).toBe(true)
    }
  })

  it('your own task completes on a plain row and a board card', () => {
    expect(opens(mine, 'listRow')).toBe(false)
    expect(opens(mine, 'boardCard')).toBe(false)
  })

  it('details opens the sheet for every open task, yours and nobody\'s included (ADEV-977)', () => {
    expect(opens(mine, 'taskDetail')).toBe(true)
    expect(opens(nobodys, 'taskDetail')).toBe(true)
    expect(opens({ assigneeId: ME, completed: true }, 'taskDetail')).toBe(false)
  })

  it('every row of a board opens the sheet, your own included (036ef139)', () => {
    expect(opens(mine, 'boardRow')).toBe(true)
    expect(opens(nobodys, 'boardRow')).toBe(true)
  })

  it('an unassigned task opens the sheet on a plain row (AWTD-919), and asks in the control on a card (ADEV-56)', () => {
    expect(opens(nobodys, 'listRow')).toBe(true)
    expect(opens(nobodys, 'boardCard')).toBe(false)
  })

  it('a completed unassigned row is a checkbox again, so one tap reopens it', () => {
    expect(opens({ assigneeId: null, completed: true }, 'listRow')).toBe(false)
  })

  it('an unknown viewer never gets a direct completion of an assigned task', () => {
    for (const surface of ['listRow', 'boardRow', 'boardCard', 'taskDetail'] as const) {
      expect(taskOptionsSheetOpens({ task: mine, currentUserId: undefined, surface }), surface).toBe(true)
    }
  })
})

describe('taskOptionsColumnId (ADEV-947)', () => {
  const columns = [
    { id: VIRTUAL_INBOX_COLUMN_ID, name: 'Inbox', kind: 'inbox' },
    { id: 'review', name: 'Review', kind: 'status' },
    { id: VIRTUAL_DONE_COLUMN_ID, name: 'Done', kind: 'done' },
  ] as unknown as ProjectBoardColumn[]
  const task = (over: Partial<Task>) => ({ id: 't', completed: false, ...over }) as Task

  it('with a board, the board\'s own columns answer, custom states included', () => {
    expect(taskOptionsColumnId(task({ statusRole: 'review' } as Partial<Task>), columns)).toBe('review')
    expect(taskOptionsColumnId(task({ completed: true }), columns)).toBe(VIRTUAL_DONE_COLUMN_ID)
  })

  it('with a board, a role the board does not have falls to Inbox, never off the board', () => {
    expect(taskOptionsColumnId(task({ statusRole: 'gone' } as Partial<Task>), columns)).toBe(VIRTUAL_INBOX_COLUMN_ID)
  })

  it('without a board, the task\'s plain status column answers', () => {
    expect(taskOptionsColumnId(task({ statusRole: 'doing' } as Partial<Task>))).toBe('doing')
  })
})

import { splitPriorityMarks } from '@/lib/priority-glyph'

describe('splitPriorityMarks (ADEV-947)', () => {
  it('names each mark\'s priority, longest mark first', () => {
    expect(splitPriorityMarks('!!! !! Only')).toEqual([
      { text: '!!!', priority: 3 },
      { text: ' ', priority: null },
      { text: '!!', priority: 2 },
      { text: ' Only', priority: null },
    ])
  })

  it('knows the none mark and a single mark', () => {
    expect(splitPriorityMarks('○ ! Only').filter(part => part.priority !== null)).toEqual([
      { text: '○', priority: 0 },
      { text: '!', priority: 1 },
    ])
  })

  it('leaves text with no marks whole', () => {
    expect(splitPriorityMarks('My Tasks')).toEqual([{ text: 'My Tasks', priority: null }])
  })
})
