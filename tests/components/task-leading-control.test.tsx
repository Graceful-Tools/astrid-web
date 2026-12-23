import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { NextIntlClientProvider } from 'next-intl'
import { TaskLeadingControl } from '@/components/task-leading-control'
import en from '@/lib/i18n/locales/en.json'

/**
 * The rendered half of task 2bb1b196: three distinct marks for three distinct
 * states. Completing a task that is not yours asks first (ADEV-56).
 */
function renderControl(props: Partial<React.ComponentProps<typeof TaskLeadingControl>> = {}) {
  const onToggleComplete = vi.fn()
  render(
    <NextIntlClientProvider locale="en" messages={en}>
      <TaskLeadingControl
        currentUserId="me"
        completed={false}
        priority={0}
        onToggleComplete={onToggleComplete}
        {...props}
      />
    </NextIntlClientProvider>
  )
  return { onToggleComplete }
}

describe('TaskLeadingControl (task 2bb1b196)', () => {
  it('renders the "U" mark, not a checkbox, when nobody owns the task', () => {
    renderControl({ assigneeId: null })

    expect(screen.getByText('U')).toBeInTheDocument()
    expect(screen.queryByTestId('task-checkbox-art')).not.toBeInTheDocument()
  })

  it('renders the checkbox when the task is yours', () => {
    renderControl({ assigneeId: 'me' })

    expect(screen.getByTestId('task-checkbox-art')).toHaveAttribute('data-checked', 'false')
    expect(screen.queryByText('U')).not.toBeInTheDocument()
  })

  it('renders the assignee mark, not a checkbox, when the task is someone else\'s', () => {
    renderControl({ assigneeId: 'other', assignee: { name: 'Ada Lovelace' } })

    expect(screen.getByText('AL')).toBeInTheDocument()
    expect(screen.queryByTestId('task-checkbox-art')).not.toBeInTheDocument()
  })

  it('opens the options sheet when the "U" mark is clicked, and never completes on that tap (ADEV-977)', async () => {
    const user = userEvent.setup()
    const onOpenOptions = vi.fn()
    const { onToggleComplete } = renderControl({ assigneeId: null, onOpenOptions })

    await user.click(screen.getByText('U'))
    expect(onOpenOptions).toHaveBeenCalledTimes(1)
    expect(onToggleComplete).not.toHaveBeenCalled()
  })

  it('opens the sheet from the keyboard too, so the "U" mark is not mouse-only', async () => {
    const user = userEvent.setup()
    const onOpenOptions = vi.fn()
    renderControl({ assigneeId: null, onOpenOptions })

    await user.tab()
    await user.keyboard('{Enter}')
    expect(onOpenOptions).toHaveBeenCalledTimes(1)
  })

  it('uses the checkbox for a completed unassigned task so its done state stays legible', () => {
    renderControl({ assigneeId: null, completed: true })

    expect(screen.getByTestId('task-checkbox-art')).toHaveAttribute('data-checked', 'true')
    expect(screen.queryByText('U')).not.toBeInTheDocument()
  })

  it('ADEV-425: draws initials on the accent fill in accent-text (core DS38)', () => {
    renderControl({ assigneeId: 'other', assignee: { name: 'Ada Lovelace' } })

    const initials = screen.getByText('AL')
    expect(initials.className).toContain('bg-[rgb(var(--theme-accent))]')
    expect(initials.className).toContain('text-[rgb(var(--theme-accent-text))]')
    expect(initials.className).not.toContain('bg-theme-active')
    expect(initials.className).not.toContain('text-theme-secondary')
  })
})
