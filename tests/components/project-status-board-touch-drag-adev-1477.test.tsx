/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1477 — a phone's long-press drag on a list's board: hold a card, push it to the screen's edge
 * and it lands in the next column, without opening. Pinned before the board's columns moved to the
 * shared renderer, and unchanged by it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { buildTask, buildTaskList } from '../fixtures/domain'
import { ProjectStatusBoard } from '@/components/project-status-board'
import { LONG_PRESS_MS } from '@/lib/touch-timing'

const list = buildTaskList({ id: 'list-a', name: 'A', projectId: 'project-1', listType: 'regular' })
const task = buildTask({ id: 't1', title: 'Hold me', completed: false, statusRole: 'ready', lists: [list] })

function renderBoard(isOneColumn = true) {
  const onUpdateTask = vi.fn()
  const onOpenTask = vi.fn()
  render(
    <ProjectStatusBoard
      allTasks={[task]}
      lists={[list]}
      selectedListId="list-a"
      currentUser={null}
      isOneColumn={isOneColumn}
      onUpdateTask={onUpdateTask}
      onCreateTask={vi.fn(async () => null)}
      onOpenTask={onOpenTask}
    />,
  )
  return { onUpdateTask, onOpenTask, card: screen.getByTestId('status-card-t1') }
}

const touch = (clientX: number) => ({ pointerId: 1, pointerType: 'touch', clientX, clientY: 100 })
const hold = () => act(() => { vi.advanceTimersByTime(LONG_PRESS_MS) })

beforeEach(() => {
  vi.useFakeTimers()
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => vi.useRealTimers())

describe('ADEV-1477: a long-press drag on a phone', () => {
  it('moves the card to the column it was pushed to, and does not open it', () => {
    const { card, onUpdateTask, onOpenTask } = renderBoard()
    fireEvent.pointerDown(card, touch(100))
    hold()
    expect(screen.getByTestId('status-column-ready')).toHaveAttribute('data-drag-target', 'true')
    fireEvent.pointerMove(card, touch(window.innerWidth - 5))
    expect(screen.getByTestId('status-column-doing')).toHaveAttribute('data-drag-target', 'true')
    expect(screen.getByTestId('status-column-ready')).not.toHaveAttribute('data-drag-target')
    fireEvent.pointerUp(card, touch(window.innerWidth - 5))
    fireEvent.click(card)
    expect(onUpdateTask).toHaveBeenCalledTimes(1)
    expect(onUpdateTask).toHaveBeenCalledWith(expect.objectContaining({ id: 't1', statusRole: 'doing', completed: false }))
    expect(onOpenTask).not.toHaveBeenCalled()
  })

  it('a finger that drifts before the hold is scrolling: nothing moves, and a tap still opens', () => {
    const { card, onUpdateTask, onOpenTask } = renderBoard()
    fireEvent.pointerDown(card, touch(100))
    fireEvent.pointerMove(card, touch(160))
    hold()
    fireEvent.pointerUp(card, touch(160))
    expect(onUpdateTask).not.toHaveBeenCalled()
    fireEvent.click(card)
    expect(onOpenTask).toHaveBeenCalledWith('t1', card, expect.anything())
  })

  it('a wide board has no long-press drag', () => {
    const { card, onUpdateTask } = renderBoard(false)
    fireEvent.pointerDown(card, touch(100))
    hold()
    fireEvent.pointerMove(card, touch(window.innerWidth - 5))
    fireEvent.pointerUp(card, touch(window.innerWidth - 5))
    expect(onUpdateTask).not.toHaveBeenCalled()
  })
})
