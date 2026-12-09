/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-705: dragging one selected task onto a list in the sidebar carries the rest of the
 * selection. A task the person cannot edit is skipped and said so; a task outside the selection
 * is dragged alone, as before.
 */

import path from 'node:path'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { useCarriedListDrop } from '@/hooks/task-manager/useCarriedListDrop'
import type { Task, TaskList } from '@/types/task'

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
const home = { id: 'home', name: 'Home' } as unknown as TaskList
const target = { id: 'target', name: 'Target' } as unknown as TaskList
const task = (id: string) => ({ id, title: id, lists: [home] }) as unknown as Task
const TASKS = [task('a'), task('b'), task('c')]

function setup(selectedIds: string[], canEdit: (t: Task) => boolean = () => true) {
  const updateTaskLists = vi.fn(async (id: string, _listIds: string[]) => task(id))
  const setTasks = vi.fn()
  const drop = renderHook(() =>
    useCarriedListDrop({
      tasks: TASKS,
      lists: [home, target],
      selectedListId: 'home',
      selectedIds,
      canEdit,
      operations: { current: { updateTaskLists } },
      setTasks,
    }),
  ).result.current
  return { drop, updateTaskLists, setTasks }
}

describe('ADEV-705 dragging a selected task onto a list', () => {
  beforeEach(() => {
    toast.mockClear()
    resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'selection' || kind === 'selectionPlan' })
  })
  afterEach(() => resetBrowserCoreRulesForTests())

  it('moves every selected task, and says how many', async () => {
    const { drop, updateTaskLists } = setup(['a', 'b'])
    expect(await drop('a', 'target', { shiftKey: false })).toBe(true)
    expect(updateTaskLists.mock.calls.map(([id, lists]) => [id, lists])).toEqual([['a', ['target']], ['b', ['target']]])
    expect(toast.mock.calls[0][0].title).toBe('tasks.bulk.movedToList Target 2')
  })

  it('Shift adds the list and keeps the others', async () => {
    const { drop, updateTaskLists } = setup(['a', 'b'])
    await drop('b', 'target', { shiftKey: true })
    expect(updateTaskLists.mock.calls.map(([, lists]) => lists)).toEqual([['home', 'target'], ['home', 'target']])
    expect(toast.mock.calls[0][0].title).toBe('tasks.bulk.addedToList Target 2')
  })

  it('skips a task the person cannot edit, on one line', async () => {
    const { drop, updateTaskLists } = setup(['a', 'b', 'c'], t => t.id !== 'b')
    await drop('a', 'target', { shiftKey: false })
    expect(updateTaskLists.mock.calls.map(([id]) => id)).toEqual(['a', 'c'])
    expect(toast.mock.calls[0][0].description).toBe('tasks.bulk.skipped.cannotEditOne 1')
  })

  it('leaves a task outside the selection to the ordinary single drop', async () => {
    const { drop, updateTaskLists } = setup(['a', 'b'])
    expect(await drop('c', 'target', { shiftKey: false })).toBe(false)
    expect(updateTaskLists).not.toHaveBeenCalled()
  })
})
