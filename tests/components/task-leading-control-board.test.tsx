/**
 * @vitest-environment jsdom
 */

/**
 * The leading control on a BOARD's task, seen in list view (task 036ef139).
 *
 * Jon: "In board view, when in 'list' mode the checkbox when tapped should
 * provide the 'status' picker (inbox, ready, doing, waiting, done, or custom
 * status)."
 *
 * Two properties, and they pull in opposite directions, which is why both are
 * pinned here:
 *
 *   the ACTION changes — tapping opens the sheet instead of completing;
 *   the MARK changed later (ADEV-457): your own OPEN task on a board card is
 *   your photo; a completed one stays the checked box.
 *
 * The dead-control rule from task ffa5bbb5 still applies: with no
 * `onOpenOptions` handler, a board task completes rather than becoming a
 * control that does nothing. (Web has had no project display mode since
 * ADEV-56; "list display mode" below is simply the only one.)
 */

import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { TaskLeadingControl } from '@/components/task-leading-control'

vi.mock('@/lib/i18n/client', () => ({ useTranslations: () => ({ t: (k: string) => k }) }))

const ME = 'user-me'
const THEM = 'user-them'

function tapTheControl(container: HTMLElement) {
  const target = container.querySelector('[class*="cursor-pointer"]')
  expect(target, 'the leading control rendered nothing tappable').toBeTruthy()
  fireEvent.click(target as Element)
}

describe('a board task in list display mode (task 036ef139)', () => {
  it('opens the status picker instead of completing', () => {
    const onToggleComplete = vi.fn()
    const onOpenOptions = vi.fn()
    const { container } = render(
      <TaskLeadingControl
        assigneeId={ME}
        currentUserId={ME}
        completed={false}
        priority={0}
        onBoard
        onToggleComplete={onToggleComplete}
        onOpenOptions={onOpenOptions}
      />,
    )
    tapTheControl(container)
    expect(onOpenOptions).toHaveBeenCalledTimes(1)
    expect(
      onToggleComplete,
      'tapping completed the task instead of opening the picker — the destructive failure',
    ).not.toHaveBeenCalled()
  })

  // PR #701 review: opening the picker is not completing, so it must not pop
  // the checkbox the way a completion does.
  it('gives no completion feedback when the tap opens the picker (completed card)', () => {
    const { container } = render(
      <TaskLeadingControl
        assigneeId={ME}
        currentUserId={ME}
        completed
        priority={0}
        onBoard
        onToggleComplete={vi.fn()}
        onOpenOptions={vi.fn()}
      />,
    )
    tapTheControl(container)
    expect(container.querySelector('[data-testid="task-checkbox-art"]')).not.toHaveClass('task-checkbox-pop')
  })

  it('pops when the same checkbox does complete, off a board', () => {
    const { container } = render(
      <TaskLeadingControl
        assigneeId={ME}
        currentUserId={ME}
        completed={false}
        priority={0}
        onToggleComplete={vi.fn()}
      />,
    )
    tapTheControl(container)
    expect(container.querySelector('[data-testid="task-checkbox-art"]')).toHaveClass('task-checkbox-pop')
  })

  it('draws my own open task as my photo, not the checkbox (ADEV-457)', () => {
    // The checkbox renders its drawn art; an avatar does not.
    const { container } = render(
      <TaskLeadingControl
        assigneeId={ME}
        currentUserId={ME}
        completed={false}
        priority={0}
        assignee={{ name: 'Jon', email: 'jon@example.com', image: null }}
        onBoard
        onToggleComplete={vi.fn()}
        onOpenOptions={vi.fn()}
      />,
    )
    expect(container.querySelector('[data-testid="task-checkbox-art"]')).toBeNull()
    expect(container.querySelector('[class*="cursor-pointer"]')).toBeTruthy()
  })

  it('keeps the checked box for my completed task on a board', () => {
    const { container } = render(
      <TaskLeadingControl
        assigneeId={ME}
        currentUserId={ME}
        completed
        priority={0}
        onBoard
        onToggleComplete={vi.fn()}
        onOpenOptions={vi.fn()}
      />,
    )
    expect(container.querySelector('[data-testid="task-checkbox-art"]')).toBeTruthy()
  })

  it("makes someone else's task tappable, since the sheet is the only route to state", () => {
    const onOpenOptions = vi.fn()
    const { container } = render(
      <TaskLeadingControl
        assigneeId={THEM}
        currentUserId={ME}
        completed={false}
        priority={1}
        assignee={{ name: 'Sam Smith', email: 'sam@example.com', image: null }}
        onBoard
        onToggleComplete={vi.fn()}
        onOpenOptions={onOpenOptions}
      />,
    )
    tapTheControl(container)
    expect(onOpenOptions).toHaveBeenCalledTimes(1)
  })

  it('never completes from my photo when no picker handler is wired (inert, like any avatar)', () => {
    const onToggleComplete = vi.fn()
    const { container } = render(
      <TaskLeadingControl
        assigneeId={ME}
        currentUserId={ME}
        completed={false}
        priority={0}
        onBoard
        onToggleComplete={onToggleComplete}
      />,
    )
    expect(container.querySelector('[class*="cursor-pointer"]')).toBeNull()
    expect(onToggleComplete).not.toHaveBeenCalled()
  })
})

describe('a task that is not on a board is untouched (task 036ef139)', () => {
  it('still completes on tap', () => {
    const onToggleComplete = vi.fn()
    const onOpenOptions = vi.fn()
    const { container } = render(
      <TaskLeadingControl
        assigneeId={ME}
        currentUserId={ME}
        completed={false}
        priority={0}
        onToggleComplete={onToggleComplete}
        onOpenOptions={onOpenOptions}
      />,
    )
    tapTheControl(container)
    expect(onToggleComplete).toHaveBeenCalledTimes(1)
    expect(onOpenOptions).not.toHaveBeenCalled()
  })
})
