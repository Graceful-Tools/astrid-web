/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1127: quick add's options sheet matches the apps (iOS is the reference).
 *  1. an empty Due field reads "No due date", full width
 *  2. the four priority buttons spread across the row
 *  3. Unassigned is a crossed-out person in a circle, with no second line
 *  4. the chosen person is an outlined row, not a filled one
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PriorityAssigneePicker } from '@/components/priority-assignee-picker'
import type { User } from '@/types/task'

vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({ t: (key: string) => key }),
}))

global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ users: [] }) }) as never

const ada = { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.com', image: null } as User

function open(selectedAssignee: User | null, availableUsers: User[] = [], dueDate: Date | null = null) {
  render(
    <PriorityAssigneePicker
      isOpen
      onClose={vi.fn()}
      onSelect={vi.fn()}
      selectedPriority={0}
      selectedAssignee={selectedAssignee}
      availableUsers={availableUsers}
      layout="quickAdd"
      dueDate={dueDate}
      onDueDateChange={vi.fn()}
    />,
  )
}

describe('ADEV-1127: quick add options sheet', () => {
  it('says "No due date" in a full-width field when no date is set', () => {
    open(null)
    const shown = screen.getByTestId('quick-add-due-date-display')
    expect(shown.textContent).toBe('No due date')
    expect(shown.className).toContain('w-full')
  })

  it('shows the chosen day in the same field', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2031-03-01T12:00:00.000Z'))
    try {
      open(null, [], new Date('2031-03-14T00:00:00.000Z'))
      expect(screen.getByTestId('quick-add-due-date-display').textContent).not.toBe('No due date')
    } finally {
      vi.useRealTimers()
    }
  })

  it('spreads the priority buttons across the row', () => {
    open(null)
    const first = screen.getAllByRole('button', { name: /^tasks\.priorityLevel/ })[0]
    expect(first.parentElement?.className).toContain('justify-between')
  })

  it('draws Unassigned as an icon in a circle with no second line', () => {
    open(null)
    expect(screen.queryByText('tasks.noOneAssigned')).toBeNull()
    expect(screen.queryByText('tasks.unassignedMark')).toBeNull()
    expect(screen.getByTestId('unassigned-icon').className).toContain('rounded-full')
  })

  it('outlines the chosen person instead of filling the row', () => {
    open(ada, [ada])
    const row = screen.getByText('Ada Lovelace').closest('button')!
    expect(row.className).toContain('border-brand')
    expect(row.className).not.toContain('bg-theme-selected')
  })
})
