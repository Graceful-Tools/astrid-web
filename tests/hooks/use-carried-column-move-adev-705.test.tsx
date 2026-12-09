/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-705: dragging one selected card onto a board column carries the rest of the selection.
 * A card the person cannot edit, or a move into Waiting for a task with no date, is skipped and
 * said so on one line; a card that is not in the selection is dragged alone, as before.
 */

import path from 'node:path'
import React from 'react'
import { renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { BulkSelectionProvider } from '@/hooks/task-manager/bulk-selection-context'
import { useCarriedColumnMove } from '@/hooks/task-manager/useCarriedColumnMove'
import type { Task, TaskList, User } from '@/types/task'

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

// The permission rule is core's and has its own tests; here the owner edits and nobody else does.
vi.mock('@/lib/list-permissions', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/list-permissions')>()),
  canUserEditTask: (user: { id: string }, _task: unknown, list: { ownerId: string }) => list.ownerId === user.id,
}))

const core = loadCoreRulesFrom(path.join(process.cwd(), 'packages', 'astrid-rules'))
const me = { id: 'me', email: 'me@example.com' } as unknown as User
const list = { id: 'l1', ownerId: 'me', privacy: 'PRIVATE', listMembers: [] } as unknown as TaskList
const readOnly = { id: 'l2', ownerId: 'someone', privacy: 'PRIVATE', listMembers: [] } as unknown as TaskList
const task = (id: string, extra: Partial<Task> = {}) => ({ id, title: id, creatorId: 'me', lists: [list], ...extra }) as unknown as Task
const TASKS = [task('a'), task('b'), task('c', { lists: [readOnly] }), task('d')]

function carried(selection: string[]) {
  const wrapper = ({ children }: { children: React.ReactNode }) => <BulkSelectionProvider ids={selection}>{children}</BulkSelectionProvider>
  return renderHook(() => useCarriedColumnMove({ tasks: TASKS, lists: [list], currentUser: me }), { wrapper }).result.current
}

describe('ADEV-705 dragging a selected card onto a column', () => {
  beforeEach(() => {
    toast.mockClear()
    resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'selection' || kind === 'selectionPlan' })
  })
  afterEach(() => resetBrowserCoreRulesForTests())

  // The cards move once the actions module has loaded, a tick after the drop is taken.
  it('moves every selected card, in selection order', async () => {
    const move = vi.fn()
    expect(carried(['b', 'a', 'd'])('a', { id: 'doing' }, move)).toBe(true)
    await vi.waitFor(() => expect(move.mock.calls.map(([t]) => t.id)).toEqual(['b', 'a', 'd']))
    expect(toast).not.toHaveBeenCalled()
  })

  it('leaves a card that is not in the selection to the ordinary single drop', () => {
    const move = vi.fn()
    expect(carried(['a', 'b'])('d', { id: 'doing' }, move)).toBe(false)
    expect(move).not.toHaveBeenCalled()
  })

  it('is the ordinary drop when nothing is extended', () => {
    const move = vi.fn()
    expect(carried([])('a', { id: 'doing' }, move)).toBe(false)
  })

  it('skips a card the person cannot edit and says so once', async () => {
    const move = vi.fn()
    expect(carried(['a', 'c'])('a', { id: 'doing' }, move)).toBe(true)
    await vi.waitFor(() => expect(toast.mock.calls.map(([t]) => t.title)).toEqual(['tasks.bulk.skipped.cannotEditOne 1']))
    expect(move.mock.calls.map(([t]) => t.id)).toEqual(['a'])
  })

  it('moves into Waiting only the cards that have a date to wait for', async () => {
    const move = vi.fn()
    const later = new Date(Date.now() + 86_400_000).toISOString()
    const wrapper = ({ children }: { children: React.ReactNode }) => <BulkSelectionProvider ids={['a', 'b']}>{children}</BulkSelectionProvider>
    const hook = renderHook(
      () => useCarriedColumnMove({ tasks: [task('a'), task('b', { dueDateTime: later as unknown as Date })], lists: [list], currentUser: me }),
      { wrapper },
    ).result.current
    expect(hook('a', { id: 'waiting' }, move)).toBe(true)
    await vi.waitFor(() => expect(toast.mock.calls.map(([t]) => t.title)).toEqual(['tasks.bulk.skipped.needsWaitConditionOne 1']))
    expect(move.mock.calls.map(([t]) => t.id)).toEqual(['b'])
  })
})
