/**
 * ADEV-947 — the one wiring of the task-options sheet.
 *
 * A surface passes the task and where a change goes. The sheet derives what
 * the four call sites each used to derive, and closes after every choice.
 */
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { Task } from '@/types/task'
import type { ProjectBoardColumn } from '@/lib/project-status'

vi.mock('@/lib/i18n/client', () => ({ useTranslations: () => ({ t: (k: string) => k }) }))
vi.mock('@/lib/api', () => ({
  apiGet: vi.fn().mockResolvedValue({ ok: true, json: async () => ({ users: [] }) }),
}))

import { TaskOptionsSheet } from '@/components/task-options-sheet'

const task = {
  id: 'task-1',
  title: 'Write the brief',
  priority: 1,
  completed: false,
  repeating: 'never',
  assigneeId: 'someone',
  assignee: { id: 'someone', name: 'Sam One', email: 'sam@example.com' },
  lists: [{ id: 'list-1', name: 'Work' }],
  statusRole: 'review',
} as unknown as Task

const columns = [
  { id: 'inbox', name: 'Inbox', kind: 'inbox' },
  { id: 'review', name: 'Review', kind: 'status' },
  { id: 'shipping', name: 'Shipping', kind: 'status' },
] as unknown as ProjectBoardColumn[]

function mount(over: Partial<React.ComponentProps<typeof TaskOptionsSheet>> = {}) {
  const handlers = {
    onClose: vi.fn(),
    onUpdateTask: vi.fn(),
    onMoveToColumn: vi.fn(),
    onToggleComplete: vi.fn(),
  }
  render(<TaskOptionsSheet task={task} isOpen currentUserId="me" {...handlers} {...over} />)
  return handlers
}

describe('TaskOptionsSheet (ADEV-947)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('a priority pick saves the whole task with the new priority, keeps the assignee, and closes', () => {
    const { onUpdateTask, onClose } = mount()
    // The mocked t() echoes the key: one label per priority chip, in order 0..3.
    fireEvent.click(screen.getAllByLabelText('tasks.priorityLevel')[3])
    expect(onUpdateTask).toHaveBeenCalledTimes(1)
    const saved = onUpdateTask.mock.calls[0][0] as Task
    expect(saved.id).toBe('task-1')
    expect(saved.priority).toBe(3)
    expect(saved.assigneeId).toBe('someone')
    expect(onClose).toHaveBeenCalled()
  })

  it('offers the board\'s own columns and marks the task\'s current one', () => {
    mount({ boardColumns: columns })
    expect(screen.getByText('Shipping')).toBeTruthy()
    expect(screen.getByText('Review').closest('button')?.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('Shipping').closest('button')?.getAttribute('aria-pressed')).toBe('false')
  })

  it('a column pick goes to the surface\'s own move function, then closes', () => {
    const { onMoveToColumn, onClose } = mount({ boardColumns: columns })
    fireEvent.click(screen.getByText('Shipping'))
    expect(onMoveToColumn).toHaveBeenCalledWith('shipping')
    expect(onClose).toHaveBeenCalled()
  })

  it('without a board it offers the plain status columns', () => {
    mount()
    expect(screen.queryByText('Shipping')).toBeNull()
    expect(screen.getByText('tasks.boardState')).toBeTruthy()
  })
})
