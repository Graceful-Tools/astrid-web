/**
 * @vitest-environment jsdom
 */

/**
 * Regression tests for task cc76307c — remove the "Task Details" header bar and
 * move the action menu inline with the title row, in both the 2-column and
 * 3-column layouts.
 *
 * The bar was not just a label: it also owned the mobile back button. Deleting
 * it naively would have stranded narrow-viewport users with no way back to the
 * list, so that is pinned here explicitly.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { Task, User } from '@/types/task'

vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: () => true }),
}))

const keyboard = vi.hoisted(() => ({ visible: false }))
vi.mock('@/hooks/shared/useMobileKeyboard', () => ({
  useMobileKeyboard: () => ({ keyboardVisible: keyboard.visible }),
}))

import { TaskHeader } from '@/components/task-detail/TaskHeader'

const user: User = { id: 'u1', email: 'u@example.com', name: 'U', createdAt: new Date() }

const task = {
  id: 't1',
  title: 'Fix repeating rollover',
  description: '',
  completed: false,
  priority: 0,
  repeating: 'never',
  lists: [{ id: 'l1', name: 'List', privacy: 'PRIVATE' }],
  comments: [],
  attachments: [],
  creator: user,
  creatorId: 'u1',
  createdAt: new Date(),
  updatedAt: new Date(),
  isPrivate: true,
  repeatFrom: 'COMPLETION_DATE',
  occurrenceCount: 0,
} as unknown as Task

function renderHeader(overrides: Record<string, unknown> = {}) {
  return render(
    <TaskHeader
      task={task}
      currentUser={user}
      tempCompleted={false}
      tempTitle={task.title}
      editingTitle={false}
      setTempTitle={vi.fn()}
      setEditingTitle={vi.fn()}
      onToggleComplete={vi.fn()}
      onSaveTitle={vi.fn()}
      onCancelTitle={vi.fn()}
      reminderDebugMode={false}
      onCopy={vi.fn()}
      onShare={vi.fn()}
      onDelete={vi.fn()}
      onTestReminder={vi.fn()}
      {...overrides}
    />
  )
}

describe('TaskHeader layout (cc76307c)', () => {
  it('aligns the checkbox with field icons when the responsive back button exists (task fbc3b0ab)', () => {
    renderHeader({ onClose: vi.fn() })

    const titleRow = screen.getByText('Fix repeating rollover').parentElement
    expect(titleRow?.className).toContain('gap-row-gap')
    expect(titleRow?.className).not.toContain('space-x-2')
  })

  it('renders the iPad-style "Task Details" bar with back, expand and actions in it (ADEV-1230)', () => {
    const onClose = vi.fn()
    const onToggle = vi.fn()
    renderHeader({ onClose, onToggleFullScreen: onToggle, fullScreen: false })
    const bar = screen.getByTestId('task-detail-bar')
    expect(bar).toHaveTextContent('Task Details')
    const back = within(bar).getByLabelText('Back to list')
    const expand = within(bar).getByLabelText('Full screen')
    expect(within(bar).getByRole('button', { name: 'Task actions' })).toBeInTheDocument()
    // The person presses them: both still work from the bar.
    back.click()
    expand.click()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onToggle).toHaveBeenCalledTimes(1)
    // The title row beneath holds only the checkbox and title.
    expect(within(bar).queryByText('Fix repeating rollover')).not.toBeInTheDocument()
  })

  it('still renders the title', () => {
    renderHeader({ onClose: vi.fn() })
    expect(screen.getByText('Fix repeating rollover')).toBeInTheDocument()
  })

  it('KEEPS the mobile back button that the removed bar used to own', () => {
    // The bar was the only route back to the list on a narrow viewport.
    // Deleting it without rehoming this button would strand those users.
    renderHeader({ onClose: vi.fn() })
    expect(screen.getByLabelText('Back to list')).toBeInTheDocument()
  })

  it('omits the back button when there is nothing to go back to', () => {
    renderHeader({})
    expect(screen.queryByLabelText('Back to list')).not.toBeInTheDocument()
  })

  it('renders the action menu', () => {
    renderHeader({ onClose: vi.fn() })
    expect(screen.getByRole('button', { name: 'Task actions' })).toBeInTheDocument()
  })
})

describe('long title stays bounded (ADEV-978)', () => {
  const long = 'astrid-core: the browser build answers the shell rules web re-decides '.repeat(20)

  it('shrinks the cap to a few lines while the keyboard is up (ADEV-1003)', () => {
    keyboard.visible = true
    try {
      renderHeader({ task: { ...task, title: long }, tempTitle: long })
      const cls = screen.getByTestId('task-detail-title').className
      expect(cls).toContain('max-h-19')
      expect(cls).not.toContain('30dvh')
    } finally {
      keyboard.visible = false
    }
  })

  it('caps the title height and scrolls inside it when viewing', () => {
    renderHeader({ task: { ...task, title: long }, tempTitle: long })
    const title = screen.getByTestId('task-detail-title')
    expect(title.className).toContain('max-h-')
    expect(title.className).toContain('overflow-y-auto')
  })

  it('does the same while editing, instead of clipping with overflow-hidden', () => {
    renderHeader({ editingTitle: true, tempTitle: long })
    const input = screen.getByTestId('task-detail-title-input')
    expect(input.className).toContain('max-h-')
    expect(input.className).toContain('overflow-y-auto')
    expect(input.className).not.toContain('overflow-hidden')
  })
})

/**
 * Task dcbbb0fa item 3 — full-screen task details.
 */
describe('full-screen toggle (dcbbb0fa)', () => {
  it('offers a full-screen control when the parent supports it', () => {
    renderHeader({ onClose: vi.fn(), onToggleFullScreen: vi.fn(), fullScreen: false })
    expect(screen.getByLabelText('Full screen')).toBeInTheDocument()
  })

  it('flips to an exit control once full screen', () => {
    renderHeader({ onClose: vi.fn(), onToggleFullScreen: vi.fn(), fullScreen: true })
    expect(screen.getByLabelText('Exit full screen')).toBeInTheDocument()
    expect(screen.queryByLabelText('Full screen')).not.toBeInTheDocument()
  })

  it('omits it entirely when the parent passes no handler', () => {
    renderHeader({ onClose: vi.fn() })
    expect(screen.queryByLabelText('Full screen')).not.toBeInTheDocument()
  })

  it('calls back when toggled', () => {
    const onToggle = vi.fn()
    renderHeader({ onClose: vi.fn(), onToggleFullScreen: onToggle, fullScreen: false })
    screen.getByLabelText('Full screen').click()
    expect(onToggle).toHaveBeenCalledTimes(1)
  })
})
