/**
 * ADEV-930: quick add gets the list row iOS has at the top of its picker sheet.
 * Picking another list sends the task there; leaving it alone sends no `listIds`,
 * so a #hashtag or a board column keeps deciding as before.
 */
import { describe, it, expect, vi } from 'vitest'
import React, { useState } from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'
import { QuickAdd } from '@/components/quick-add'

vi.mock('@/components/TaskManager/lazy-panels', async () => {
  const mod = await import('@/components/priority-assignee-picker')
  return { LazyPriorityAssigneePicker: mod.PriorityAssigneePicker }
})

const lists = [
  buildTaskList({ id: 'list-1', name: 'Groceries' }),
  buildTaskList({ id: 'list-2', name: 'Errands' }),
]

function Harness({ onCreateTask }: { onCreateTask: (title: string, options?: Record<string, unknown>) => Promise<string | null> }) {
  const [input, setInput] = useState('Buy milk')
  return (
    <QuickAdd
      selectedListId="list-1"
      availableLists={lists}
      availableUsers={[]}
      quickTaskInput={input}
      setQuickTaskInput={setInput}
      onCreateTask={onCreateTask}
      onKeyDown={() => {}}
      isSessionReady
    />
  )
}

describe('quick add list picker (ADEV-930)', () => {
  it('ADEV-930: a list picked in the sheet is sent as listIds', async () => {
    const onCreateTask = vi.fn().mockResolvedValue('t1')
    render(<Harness onCreateTask={onCreateTask} />)

    fireEvent.click(screen.getByLabelText('Select priority or assignee'))
    const select = (await screen.findByLabelText('List')) as HTMLSelectElement
    expect(select.value).toBe('list-1')
    fireEvent.change(select, { target: { value: 'list-2' } })
    fireEvent.click(screen.getByLabelText('Add task'))

    await waitFor(() => expect(onCreateTask).toHaveBeenCalled())
    expect(onCreateTask.mock.calls[0][1]).toMatchObject({ listIds: ['list-2'] })
  })

  it('ADEV-930: leaving the list alone sends no listIds', async () => {
    const onCreateTask = vi.fn().mockResolvedValue('t1')
    render(<Harness onCreateTask={onCreateTask} />)

    fireEvent.click(screen.getByLabelText('Add task'))

    await waitFor(() => expect(onCreateTask).toHaveBeenCalled())
    expect(onCreateTask.mock.calls[0][1]).not.toHaveProperty('listIds')
  })
})
