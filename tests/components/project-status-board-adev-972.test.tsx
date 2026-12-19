/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-972 — a card added in a list board's column joins the list the board shows. Core answers
 * "which list does a new task join" for the whole project; the board draws one list, so taking
 * core's answer put the card in another list and the board never showed it.
 */
import { describe, expect, it, vi } from 'vitest'
import { render, fireEvent, waitFor, within } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'
import { ProjectStatusBoard } from '@/components/project-status-board'

vi.mock('@/lib/project-view', async importOriginal => {
  const original = await importOriginal<typeof import('@/lib/project-view')>()
  return {
    ...original,
    projectViewCoreReady: () => true,
    subscribeProjectViewCore: () => () => {},
    // Core's answer for the project: its first list, with a picker over both.
    askNewTask: () => ({ listId: 'list-a', choices: ['list-a', 'list-b'], offersPicker: true }),
  }
})

describe('ADEV-972 list board quick add', () => {
  it('ADEV-972: the card joins the selected list, not the list core picks for the project', async () => {
    const a = buildTaskList({ id: 'list-a', name: 'A', projectId: 'project-1', listType: 'regular' })
    const b = buildTaskList({ id: 'list-b', name: 'B', projectId: 'project-1', listType: 'regular' })
    const onCreateTask = vi.fn(async (): Promise<string | null> => null)
    const { getByTestId } = render(
      <ProjectStatusBoard
        allTasks={[]}
        lists={[a, b]}
        selectedListId="list-b"
        currentUser={null}
        onUpdateTask={() => {}}
        onCreateTask={onCreateTask}
      />,
    )
    const field = within(getByTestId('status-add-__virtual_inbox__')).getByRole('textbox')
    fireEvent.change(field, { target: { value: 'Ship it' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => expect(onCreateTask).toHaveBeenCalled())
    expect(onCreateTask).toHaveBeenCalledWith('Ship it', expect.objectContaining({ listIds: ['list-b'] }))
  })
})
