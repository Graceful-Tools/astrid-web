/**
 * @vitest-environment jsdom
 */
/**
 * ADEV-977: the options sheet is laid out as iOS draws it. Priority, then one
 * assignee row (the people list folds out behind it), then board state, then
 * "Mark as done" last.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { PriorityAssigneePicker } from '@/components/priority-assignee-picker'

vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({ t: (key: string) => key }),
}))

const SAM = { id: 'user-sam', name: 'Sam Smith', email: 'sam@example.com', createdAt: new Date() }
const ANN = { id: 'user-ann', name: 'Ann Lee', email: 'ann@example.com', createdAt: new Date() }

global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ users: [SAM, ANN] }) }) as never

function openSheet(props: Record<string, unknown> = {}) {
  const onSelect = vi.fn()
  render(
    <PriorityAssigneePicker
      isOpen
      onClose={vi.fn()}
      onSelect={onSelect}
      selectedPriority={0}
      selectedAssignee={SAM}
      assigneeId={SAM.id}
      availableUsers={[]}
      taskId="task-1"
      statusColumns={[{ id: 'ready', name: 'Ready' }]}
      selectedColumnId="ready"
      onStatusSelect={vi.fn()}
      completed={false}
      onToggleComplete={vi.fn()}
      {...props}
    />,
  )
  return onSelect
}

describe('options sheet layout (ADEV-977)', () => {
  it('shows the assignee as one row, and the people only after a tap', async () => {
    const onSelect = openSheet()
    expect(screen.getByTestId('assignee-row')).toHaveTextContent('Sam Smith')
    expect(screen.queryByText('Ann Lee')).toBeNull()

    fireEvent.click(screen.getByTestId('assignee-row'))
    fireEvent.click(await screen.findByText('Ann Lee'))

    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(0, expect.objectContaining({ id: ANN.id })))
  })

  it('puts Mark as done after the assignee row', () => {
    openSheet()
    const row = screen.getByTestId('assignee-row')
    const done = screen.getByTestId('task-options-complete')
    expect(row.compareDocumentPosition(done) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
