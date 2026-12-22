/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-823 (Jon, 2026-12-11): "Mark as complete is a completely different ui.
 * It should match mark as to-do but with an unchecked checkbox and 'mark as
 * done' as the text."
 *
 * For a task that is not yours (or nobody's) the quick changer swapped its
 * "Mark as done" row for a muted line plus Cancel / Complete buttons. iOS
 * dropped that block in ADEV-70/79: it is the same row with the holder note
 * under the label, and tapping the row is the confirmation. Web follows iOS.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { PriorityAssigneePicker } from '@/components/priority-assignee-picker'
import { SHEET } from '@/lib/design/sheet-tokens'

vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({
    t: (key: string, replacements?: Record<string, string>) =>
      replacements ? `${key} ${Object.values(replacements).join(' ')}`.trim() : key,
  }),
}))

global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ users: [] }) }) as never

const ME = 'user-me'
const THEM = { id: 'user-them', name: 'Sam Smith', email: 'sam@example.com', createdAt: new Date() }

function openSheet(props: Record<string, unknown>) {
  return render(
    <PriorityAssigneePicker
      isOpen
      onClose={vi.fn()}
      onSelect={vi.fn()}
      selectedPriority={0}
      selectedAssignee={THEM}
      availableUsers={[]}
      currentUserId={ME}
      completed={false}
      {...props}
    />,
  )
}

describe('ADEV-823: "Mark as done" is the same row as "Mark as to-do"', () => {
  it("someone else's task: the checkbox row saying Mark as done, with whose it is inside it", () => {
    openSheet({ onToggleComplete: vi.fn() })

    const row = screen.getByTestId('task-options-complete')
    expect(row.className).toContain('bg-secondary')
    expect(row).toHaveTextContent('tasks.markAsDone')
    expect(row).toContainElement(screen.getByTestId('task-options-complete-icon'))
    expect(row).toContainElement(screen.getByTestId('task-options-complete-holder'))
    expect(screen.getByTestId('task-options-complete-holder')).toHaveTextContent(/Sam Smith/)

    expect(screen.queryByTestId('task-options-complete-cancel')).toBeNull()
    expect(screen.queryByRole('button', { name: 'common.complete' })).toBeNull()
  })

  it('an unassigned task: the same row, saying nobody holds it', () => {
    openSheet({ onToggleComplete: vi.fn(), selectedAssignee: null })

    const row = screen.getByTestId('task-options-complete')
    expect(row).toHaveTextContent('tasks.markAsDone')
    expect(row).toHaveTextContent('tasks.confirmCompleteUnassigned')
    expect(screen.queryByTestId('task-options-complete-cancel')).toBeNull()
  })

  it('one tap on the row completes it: the sheet was the confirmation', () => {
    const onToggleComplete = vi.fn()
    openSheet({ onToggleComplete })

    fireEvent.click(screen.getByTestId('task-options-complete'))

    expect(onToggleComplete).toHaveBeenCalledTimes(1)
    expect(screen.getAllByRole('dialog')).toHaveLength(1) // the sheet itself, no second dialog
  })

  it('your own task has no holder note', () => {
    openSheet({
      onToggleComplete: vi.fn(),
      selectedAssignee: { id: ME, name: 'Me', email: 'me@example.com', createdAt: new Date() },
    })

    expect(screen.getByTestId('task-options-complete')).toHaveTextContent('tasks.markAsDone')
    expect(screen.queryByTestId('task-options-complete-holder')).toBeNull()
  })

  /*
   * PR #1321 review: the Cancel button was the sheet's only keyboard way out
   * for someone else's task. The backdrop is aria-hidden and not focusable, so
   * Escape has to dismiss the sheet, without completing anything.
   */
  it('Escape dismisses the sheet without completing the task', () => {
    vi.useFakeTimers()
    try {
      const onClose = vi.fn()
      const onToggleComplete = vi.fn()
      openSheet({ onClose, onToggleComplete })

      fireEvent.keyDown(document, { key: 'Escape' })
      vi.advanceTimersByTime(SHEET.presentMs + 50)

      expect(onClose).toHaveBeenCalledTimes(1)
      expect(onToggleComplete).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })
})
