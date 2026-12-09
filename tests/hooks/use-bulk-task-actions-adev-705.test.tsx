/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-705: the actions that work on one task work on the whole selection. Core's plan says which
 * tasks an action reaches; each applied task goes through the same single write, in selection
 * order; a task the person cannot edit is skipped and reported on one line; delete asks once.
 */

import path from 'node:path'
import { act, render, renderHook, screen, fireEvent } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { useBulkTaskActions } from '@/hooks/task-manager/useBulkTaskActions'
import type { Task } from '@/types/task'

const toast = vi.fn()
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }))
vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({
    t: (key: string, replacements?: Record<string, unknown>) =>
      replacements ? `${key} ${Object.values(replacements).join(' ')}`.trim() : key,
    tArray: () => [],
    locale: 'en',
    messages: null,
  }),
}))

const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))
const task = (id: string, extra: Partial<Task> = {}) => ({ id, title: id, priority: 0, completed: false, ...extra }) as unknown as Task
const TASKS = [task('a'), task('b'), task('c'), task('d')]

function setup(selectedIds: string[], canEdit: (t: Task) => boolean = () => true) {
  const updateTask = vi.fn()
  const deleteTask = vi.fn()
  const hook = renderHook(() => useBulkTaskActions({ selectedIds, tasks: TASKS, canEdit, updateTask, deleteTask }))
  return { hook, updateTask, deleteTask }
}

describe('ADEV-705 useBulkTaskActions', () => {
  beforeEach(() => {
    toast.mockClear()
    resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'selection' || kind === 'selectionPlan' })
  })
  afterEach(() => resetBrowserCoreRulesForTests())

  it('sets one priority on every selected task, in selection order', async () => {
    const { hook, updateTask } = setup(['c', 'a', 'b'])
    await act(async () => { await hook.result.current.run({ kind: 'setPriority', priority: 3 }) })
    expect(updateTask.mock.calls.map(([t]) => [t.id, t.priority])).toEqual([['c', 3], ['a', 3], ['b', 3]])
    expect(toast).not.toHaveBeenCalled()
  })

  it('skips a task the person cannot edit and says so once', async () => {
    const { hook, updateTask } = setup(['a', 'b', 'c'], t => t.id !== 'b')
    await act(async () => { await hook.result.current.run({ kind: 'setPriority', priority: 2 }) })
    expect(updateTask.mock.calls.map(([t]) => t.id)).toEqual(['a', 'c'])
    expect(toast).toHaveBeenCalledTimes(1)
    expect(toast.mock.calls[0][0].title).toBe('tasks.bulk.skipped.cannotEditOne 1')
  })

  it('skips a selected task that is no longer in the cache', async () => {
    const { hook, updateTask } = setup(['a', 'gone'])
    await act(async () => { await hook.result.current.run({ kind: 'setPriority', priority: 1 }) })
    expect(updateTask.mock.calls.map(([t]) => t.id)).toEqual(['a'])
    expect(toast.mock.calls[0][0].title).toBe('tasks.bulk.skipped.notFoundOne 1')
  })

  it('completes them all, and reopens them all once every one is done', async () => {
    const first = setup(['a', 'b'])
    await act(async () => { await first.hook.result.current.run({ kind: 'complete' }) })
    expect(first.updateTask.mock.calls.map(([t]) => t.completed)).toEqual([true, true])

    const done = [task('a', { completed: true }), task('b', { completed: true })]
    const updateTask = vi.fn()
    const { result } = renderHook(() => useBulkTaskActions({ selectedIds: ['a', 'b'], tasks: done, canEdit: () => true, updateTask, deleteTask: vi.fn() }))
    await act(async () => { await result.current.run({ kind: 'complete' }) })
    expect(updateTask.mock.calls.map(([t]) => t.completed)).toEqual([false, false])
  })

  it('removes the due date from each selected task', async () => {
    const { hook, updateTask } = setup(['a', 'b'])
    await act(async () => { await hook.result.current.run({ kind: 'removeDueDate' }) })
    expect(updateTask.mock.calls.map(([t]) => t.dueDateTime)).toEqual([null, null])
  })

  it('does nothing before core can answer', async () => {
    resetBrowserCoreRulesForTests(null)
    const { hook, updateTask } = setup(['a', 'b'])
    await act(async () => { await hook.result.current.run({ kind: 'setPriority', priority: 3 }) })
    expect(updateTask).not.toHaveBeenCalled()
  })

  it('delete asks once with the count, and deletes nothing until confirmed', async () => {
    const { hook, deleteTask } = setup(['a', 'b', 'c'])
    act(() => hook.result.current.requestDelete())
    const { unmount } = render(<>{hook.result.current.deleteDialog}</>)
    // The dialog is loaded when it is first asked for.
    expect(await screen.findByText('tasks.bulk.deleteConfirm 3')).toBeTruthy()
    expect(deleteTask).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByText('common.delete')) })
    expect(deleteTask.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'c'])
    unmount()
  })
})
