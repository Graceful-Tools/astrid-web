/** ADEV-1477 — which cards each column of any board shows, and in what order. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildTask } from '../fixtures/domain'
import { boardCells, presentBoardColumns } from '@/lib/board-presentation'
import { getProjectBoardColumns } from '@/lib/project-status'

const columns = getProjectBoardColumns(undefined)
const done = (id: string, completedAt: string) => buildTask({ id, completed: true, completedAt: new Date(completedAt) })
const ids = (presented: ReturnType<typeof presentBoardColumns>, kindOrId: string) =>
  presented.find(({ column }) => column.kind === kindOrId || column.id === kindOrId)!.tasks.map(task => task.id)

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-29T12:00:00'))
})
afterEach(() => vi.useRealTimers())

describe('board presentation', () => {
  const asked = { attentionReason: 'agent_question', attentionAt: '2026-12-29T10:00:00.000Z' } as object
  const sorted = [
    done('old', '2020-01-15T12:00:00'),
    done('earlier', '2026-12-29T08:00:00'),
    buildTask({ id: 'plain', completed: false }),
    buildTask({ id: 'asked', completed: false, ...asked }),
    buildTask({ id: 'r1', completed: false, statusRole: 'ready' }),
    buildTask({ id: 'r2', completed: false, statusRole: 'ready', ...asked }),
    buildTask({ id: 'd1', completed: false, statusRole: 'doing' }),
    done('later', '2026-12-29T09:00:00'),
  ]
  const cells = boardCells(sorted, columns)

  it('draws every column, in board order, empty ones included', () => {
    expect(presentBoardColumns(columns, cells, { kind: 'all_time' }).map(({ column }) => column.id)).toEqual(columns.map(column => column.id))
    expect(presentBoardColumns(columns, {}, { kind: 'all_time' }).every(({ tasks }) => tasks.length === 0)).toBe(true)
  })

  it('Done is newest first, and only the chosen period', () => {
    expect(ids(presentBoardColumns(columns, cells, { kind: 'this_week' }), 'done')).toEqual(['later', 'earlier'])
    expect(ids(presentBoardColumns(columns, cells, { kind: 'all_time' }), 'done')).toEqual(['later', 'earlier', 'old'])
  })

  it('a card that needs a person comes first in Inbox and Ready; other cards keep their order', () => {
    const presented = presentBoardColumns(columns, cells, { kind: 'this_week' })
    expect(ids(presented, 'inbox')).toEqual(['asked', 'plain'])
    expect(ids(presented, 'ready')).toEqual(['r2', 'r1'])
    expect(ids(presented, 'doing')).toEqual(['d1'])
  })

  it('the ids a selection reaches are the cards drawn', () => {
    for (const { tasks, columnIds } of presentBoardColumns(columns, cells, { kind: 'this_week' })) {
      expect(columnIds).toEqual(tasks.map(task => task.id))
    }
  })
})
