/**
 * ADEV-1008 — adding a task from the board shows the card at once.
 *
 * handleCreateTask used to put the task on screen only after the POST
 * returned. The optimistic row (a `temp-` id) goes in first, and is swapped for
 * the server's task on success or dropped on failure.
 */
import { describe, expect, it } from 'vitest'
import {
  buildOptimisticTask,
  removeOptimisticTask,
  settleOptimisticTask,
} from '@/hooks/task-manager/merge-tasks'
import type { Task } from '@/types/task'

const t = (id: string, title = id) => ({ id, title }) as unknown as Task
const creator = { id: 'u1', name: 'Jon', email: 'j@x.co', createdAt: new Date() }

describe('optimistic created task (ADEV-1008)', () => {
  it('builds a temp- row carrying the title, lists and board column', () => {
    const task = buildOptimisticTask(
      { title: 'Ship it', listIds: ['l1'], priority: 2, statusRole: 'ready', assigneeId: 'u1' },
      creator,
      [{ id: 'l1', name: 'Board' } as never],
    )
    expect(task.id.startsWith('temp-')).toBe(true)
    expect(task.title).toBe('Ship it')
    expect(task.statusRole).toBe('ready')
    expect(task.priority).toBe(2)
    expect(task.lists.map(l => l.id)).toEqual(['l1'])
    expect(task.completed).toBe(false)
  })

  it('swaps the temp row for the server task in place, once', () => {
    const result = settleOptimisticTask([t('temp-1'), t('a')], 'temp-1', t('srv'))
    expect(result.map(x => x.id)).toEqual(['srv', 'a'])
  })

  it('does not duplicate when the SSE echo already added the server task', () => {
    const result = settleOptimisticTask([t('srv', 'sse'), t('temp-1'), t('a')], 'temp-1', t('srv', 'post'))
    expect(result.map(x => x.id)).toEqual(['srv', 'a'])
    expect(result[0].title).toBe('post')
  })

  it('drops the temp row when the create fails', () => {
    expect(removeOptimisticTask([t('temp-1'), t('a')], 'temp-1').map(x => x.id)).toEqual(['a'])
  })
})
