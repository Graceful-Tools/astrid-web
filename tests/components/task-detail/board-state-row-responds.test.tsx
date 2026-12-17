/**
 * @vitest-environment jsdom
 */

/**
 * AWTD-1253 — "Status buttons in task details are unresponsive in list view."
 *
 * Diagnostic first, regression second. The board-state row renders in BOTH
 * display modes since AWTD-1665 (core CONTRACTS D63, AITD-555):
 * `showsTaskDetailProjectState` is `isInProject && !isReadOnly`. List view is
 * where this report was filed, so it is where these buttons are exercised.
 *
 * These assert the contract the row owes its parent: a click resolves the move
 * through the board's own planner and hands the result to `onUpdate`. If this
 * passes, the row is innocent and the fault is downstream in persistence —
 * which is worth knowing before changing any UI.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Task, TaskList } from '@/types/task'

vi.mock('@/lib/i18n/client', () => ({
  useTranslations: () => ({ t: (key: string) => key }),
}))

// The row reads its columns through the shared cached hook; a board with the
// default columns is what an ordinary project list has.
vi.mock('@/hooks/useProjectCustomStates', () => ({
  useProjectCustomStates: () => undefined,
}))

import { TaskDetailBoardStateRow } from '@/components/task-detail/TaskDetailBoardStateRow'

const projectList = { id: 'board', name: 'Board', projectId: 'p1' } as TaskList

function task(over: Partial<Task> = {}): Task {
  return {
    id: 't1',
    title: 'A task on a project list',
    completed: false,
    statusRole: null,
    lists: [{ id: 'board', name: 'Board', privacy: 'PRIVATE' }],
    ...over,
  } as unknown as Task
}

describe('the board-state row responds in list view (AWTD-1253)', () => {
  const onUpdate = vi.fn()
  beforeEach(() => onUpdate.mockClear())

  const renderRow = () =>
    render(
      <TaskDetailBoardStateRow
        task={task()}
        availableLists={[projectList]}
        readOnly={false}
        onUpdate={onUpdate}
      />,
    )

  const openMenu = () => userEvent.click(screen.getByTestId('task-detail-board-state-trigger'))

  it('renders a dropdown trigger, closed until opened (ADEV-928)', async () => {
    renderRow()
    expect(screen.getByRole('button', { name: 'tasks.boardState' })).toBeTruthy()
    expect(screen.queryByTestId('task-detail-board-state-ready')).toBeNull()
    await openMenu()
    expect(screen.getByTestId('task-detail-board-state-ready')).toBeTruthy()
  })

  it('hands a move to onUpdate when a state is chosen', async () => {
    renderRow()
    await openMenu()
    await userEvent.click(screen.getByTestId('task-detail-board-state-ready'))

    expect(onUpdate).toHaveBeenCalledTimes(1)
    const updated = onUpdate.mock.calls[0][0] as Task
    expect(updated.statusRole).toBe('ready')
    expect(updated.completed).toBe(false)
  })

  it('keeps the task on its list rather than dropping memberships', async () => {
    // resolveProjectColumnMove strips the stale `listType: 'status'` membership
    // and returns the ids to keep. Mapping those back through availableLists is
    // the row's job, and getting it wrong would silently remove the task from
    // the board it was just filed on.
    renderRow()
    await openMenu()
    await userEvent.click(screen.getByTestId('task-detail-board-state-ready'))
    const updated = onUpdate.mock.calls[0][0] as Task
    expect((updated.lists ?? []).map(list => list.id)).toContain('board')
  })

  it('renders nothing for a read-only viewer', () => {
    const { container } = render(
      <TaskDetailBoardStateRow
        task={task()}
        availableLists={[projectList]}
        readOnly
        onUpdate={onUpdate}
      />,
    )
    expect(container.firstChild).toBeNull()
  })
})

describe('the click is REFLECTED, which is what "unresponsive" means to a user (AWTD-1253)', () => {
  const onUpdate = vi.fn()

  const renderWith = (statusRole: string) =>
    render(
      <TaskDetailBoardStateRow
        task={task({ statusRole } as Partial<Task>)}
        availableLists={[projectList]}
        readOnly={false}
        onUpdate={onUpdate}
      />,
    )

  it('shows the task’s current state on the trigger and checks it in the menu', async () => {
    // The write can succeed and still look dead: the pane re-renders from the
    // updated task, so if the role does not map back to a state, nothing shows
    // it and the control reads as unresponsive.
    renderWith('ready')
    const trigger = screen.getByTestId('task-detail-board-state-trigger')
    expect(trigger.textContent).toContain('Ready')
    await userEvent.click(trigger)
    expect(screen.getByTestId('task-detail-board-state-ready').getAttribute('aria-checked')).toBe('true')
  })

  it('and does not leave Inbox checked once a role is set', async () => {
    renderWith('doing')
    await userEvent.click(screen.getByTestId('task-detail-board-state-trigger'))
    expect(screen.getByTestId('task-detail-board-state-doing').getAttribute('aria-checked')).toBe('true')
    const inbox = screen.queryByTestId('task-detail-board-state-inbox')
    if (inbox) expect(inbox.getAttribute('aria-checked')).toBe('false')
  })
})
