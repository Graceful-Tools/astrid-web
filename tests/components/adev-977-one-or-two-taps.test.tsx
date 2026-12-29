/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-977: completing a task takes ONE tap on a checkbox, and TWO on any other mark.
 *
 * Jon, 2026-12-23: "Tapping on regular checkbox should complete in one tap. Tapping on
 * unassigned, assigned to someone else, or your own task when shows your face (eg as in a
 * project) should be 2 taps. Tap 1: see the quick modal. Tap 2: checkbox with mark as done.
 * Never show the Unassigned conf overlay."
 *
 * iOS already does this: the sheet's row is the confirmation, with one line saying whose task
 * it is. Supersedes the "Complete this task?" overlay on top of the sheet (ADEV-56, ADEV-71).
 */
import React from 'react'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import type { Task, TaskList } from '@/types/task'

vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({
    t: (key: string, replacements?: Record<string, string>) =>
      replacements ? `${key} ${Object.values(replacements).join(' ')}`.trim() : key,
    tArray: () => [],
    locale: 'en',
    messages: null,
  }),
}))
const api = vi.hoisted(() => ({ apiGet: vi.fn(), apiPut: vi.fn() }))
vi.mock('@/lib/api', () => api)
// The real dialog, there at once: a lazy one would let "never asks" pass by being late.
vi.mock('@/components/TaskManager/lazy-panels', async importOriginal => ({
  ...(await importOriginal<typeof import('@/components/TaskManager/lazy-panels')>()),
  LazyCompletionConfirmation: (await import('@/components/completion-confirmation-dialog')).CompletionConfirmation,
}))

import { ProjectStatusBoard } from '@/components/project-status-board'
import { TaskLeadingControl } from '@/components/task-leading-control'
import { useCompletionConfirmation } from '@/components/completion-confirmation'
import { taskOptionsSheetOpens } from '@/lib/task-options-sheet'

const ME = 'me'
const THEM = 'them'
const overlay = () => screen.queryByText('tasks.confirmCompleteTitle')

beforeEach(() => {
  vi.clearAllMocks()
  api.apiGet.mockResolvedValue({ ok: true, json: async () => ({ users: [], listIds: null }) })
})

describe('which tap opens the sheet (ADEV-977)', () => {
  const opens = (assigneeId: string | null, surface: 'taskDetail' | 'boardCard', completed = false) =>
    taskOptionsSheetOpens({ task: { assigneeId, completed }, currentUserId: ME, surface })

  it('details: your own checkbox completes at once; anyone else\'s and nobody\'s open the sheet', () => {
    expect(opens(ME, 'taskDetail')).toBe(false)
    expect(opens(null, 'taskDetail')).toBe(true)
    expect(opens(THEM, 'taskDetail')).toBe(true)
    expect(opens(ME, 'taskDetail', true)).toBe(false)
    expect(opens(null, 'taskDetail', true)).toBe(false)
  })

  it('board card: every card opens it, your own face included, as on iOS', () => {
    for (const who of [ME, null, THEM]) expect(opens(who, 'boardCard'), String(who)).toBe(true)
  })

  it('details passes no override that sends your own checkbox to the sheet', () => {
    const header = readFileSync(join(process.cwd(), 'components/task-detail/TaskHeader.tsx'), 'utf8')
    expect(header).not.toContain('alwaysOpensOptions')
  })
})

describe('a board card completes in two taps, with no overlay (ADEV-977)', () => {
  const list = { id: 'l1', name: 'Launch', color: '#000', ownerId: ME, privacy: 'PRIVATE', listType: 'regular', projectId: 'p1' } as unknown as TaskList
  const card = (assigneeId: string | null) => ({
    id: 't1', title: 'Ship it', completed: false, priority: 0, repeating: 'never', statusRole: 'doing',
    assigneeId, assignee: assigneeId ? { id: assigneeId, name: 'Sam' } : null, lists: [list],
    createdAt: new Date(), updatedAt: new Date(),
  }) as unknown as Task

  function openSheet(assigneeId: string | null) {
    const onUpdateTask = vi.fn()
    render(
      <ProjectStatusBoard allTasks={[card(assigneeId)]} lists={[list]} selectedListId="l1"
        currentUser={{ id: ME } as never} onUpdateTask={onUpdateTask} onCreateTask={async () => null} />,
    )
    const name = assigneeId ? 'tasks.taskOptions' : 'tasks.unassigned'
    fireEvent.click(within(screen.getByTestId('status-card-t1')).getByRole('button', { name }))
    expect(onUpdateTask).not.toHaveBeenCalled()
    expect(overlay()).toBeNull()
    return onUpdateTask
  }

  for (const [who, assigneeId] of [['an unassigned', null], ["someone else's", THEM], ['your own', ME]] as const) {
    it(`${who} card: Mark as done is the second tap and completes`, () => {
      const onUpdateTask = openSheet(assigneeId)
      fireEvent.click(screen.getByTestId('task-options-complete'))
      expect(overlay()).toBeNull()
      expect(onUpdateTask).toHaveBeenCalledWith(expect.objectContaining({ id: 't1', completed: true }))
    })

    it(`${who} card: choosing Done in the sheet completes too`, () => {
      const onUpdateTask = openSheet(assigneeId)
      fireEvent.click(within(screen.getByRole('group', { name: 'tasks.boardState' })).getByRole('button', { name: 'Done' }))
      expect(overlay()).toBeNull()
      expect(onUpdateTask).toHaveBeenCalledWith(expect.objectContaining({ completed: true }))
    })
  }
})

describe('the unassigned overlay is gone everywhere (ADEV-977)', () => {
  function Probe({ assigneeId, complete }: { assigneeId: string | null; complete: () => void }) {
    const completion = useCompletionConfirmation(ME)
    return <><button onClick={() => completion.request({ assigneeId }, complete)}>go</button>{completion.dialog}</>
  }

  it('completes nobody\'s task without a dialog, however the API spells it', () => {
    for (const nobody of [null, '']) {
      const complete = vi.fn()
      const { unmount } = render(<Probe assigneeId={nobody} complete={complete} />)
      fireEvent.click(screen.getByText('go'))
      expect(complete).toHaveBeenCalledTimes(1)
      expect(overlay()).toBeNull()
      unmount()
    }
  })

  it('still asks for someone else\'s task where there is no sheet (a drag, the shortcut)', () => {
    const complete = vi.fn()
    render(<Probe assigneeId={THEM} complete={complete} />)
    fireEvent.click(screen.getByText('go'))
    expect(complete).not.toHaveBeenCalled()
    expect(overlay()).toBeTruthy()
  })

  it('the "U" never completes on a stray tap: with no sheet to open it does nothing', () => {
    const onToggleComplete = vi.fn()
    const { container } = render(
      <TaskLeadingControl assigneeId={null} currentUserId={ME} completed={false} priority={0} onToggleComplete={onToggleComplete} />,
    )
    expect(container.querySelector('[role="button"]')).toBeNull()
  })
})
