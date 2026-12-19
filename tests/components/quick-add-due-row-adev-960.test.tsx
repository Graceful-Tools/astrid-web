/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-960: core's composer `rows` include Due on every surface, so the quick-add sheet draws a
 * Due row after Priority. Picking a day reports an all-day instant; clearing reports null.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { PriorityAssigneePicker } from '@/components/priority-assignee-picker'

vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({ t: (key: string) => key }),
}))

global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ users: [] }) }) as never

function open(dueDate: Date | null, onDueDateChange?: (due: Date | null) => void) {
  render(
    <PriorityAssigneePicker
      isOpen
      onClose={vi.fn()}
      onSelect={vi.fn()}
      selectedPriority={0}
      selectedAssignee={null}
      availableUsers={[]}
      layout="quickAdd"
      dueDate={dueDate}
      onDueDateChange={onDueDateChange}
    />,
  )
}

describe('ADEV-960: the quick-add Due row', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T12:00:00.000Z'))
  })
  afterEach(() => vi.useRealTimers())

  it('is absent when the caller offers no due handler', () => {
    open(null)
    expect(screen.queryByTestId('quick-add-due-date')).toBeNull()
  })

  it('reports the picked day as an all-day instant', () => {
    const onChange = vi.fn()
    open(null, onChange)
    fireEvent.change(screen.getByTestId('quick-add-due-date'), { target: { value: '2026-12-25' } })
    const due = onChange.mock.calls[0][0] as Date
    expect(due.toISOString()).toBe('2026-12-25T00:00:00.000Z')
  })

  it('shows the chosen day and clears it', () => {
    const onChange = vi.fn()
    open(new Date('2026-12-25T00:00:00.000Z'), onChange)
    expect((screen.getByTestId('quick-add-due-date') as HTMLInputElement).value).toBe('2026-12-25')
    fireEvent.click(screen.getByText('actions.clear'))
    expect(onChange).toHaveBeenCalledWith(null)
  })
})
