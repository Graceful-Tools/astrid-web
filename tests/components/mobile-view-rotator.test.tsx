/**
 * AWTD-1183 — "UX consistency: list chat / messages panel".
 *
 * Jon's decision: web in one column matches the iPhone app. The iPhone header
 * carries ONE icon that steps through the views (list → messages → board);
 * web showed a three-button List / Board / Messages strip instead.
 */
import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TaskViewToggle } from '@/components/TaskManager/Header/TaskViewToggle'

vi.mock('@/lib/i18n/client', () => ({ useTranslations: () => ({ t: (k: string) => k }) }))

const base = {
  isOneColumn: true,
  hasProjectBoard: true,
  chatAvailable: true,
  activeView: 'list' as const,
  isSearching: false,
  activePanel: 'tasks' as const,
  taskViewMode: 'list' as const,
}

function renderToggle(overrides: Partial<React.ComponentProps<typeof TaskViewToggle>> = {}) {
  const onTaskViewModeChange = vi.fn()
  const onToggleActivePanel = vi.fn()
  render(
    <TaskViewToggle
      {...base}
      onTaskViewModeChange={onTaskViewModeChange}
      onToggleActivePanel={onToggleActivePanel}
      {...overrides}
    />,
  )
  return { onTaskViewModeChange, onToggleActivePanel }
}

describe('one-column header view rotator (AWTD-1183)', () => {
  it('is a single icon button, not a strip of segments', () => {
    renderToggle()
    expect(screen.getByTestId('header-view-rotator')).toBeInTheDocument()
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByTestId('header-unified-toggle')).not.toBeInTheDocument()
  })

  it('names the view the next tap opens', () => {
    renderToggle()
    const rotator = screen.getByTestId('header-view-rotator')
    expect(rotator).toHaveAttribute('data-current', 'list')
    expect(rotator).toHaveAttribute('data-next', 'messages')
    expect(rotator).toHaveAttribute('aria-label', 'viewRotator.showMessages')
  })

  it('list → messages opens the chat panel', () => {
    const { onToggleActivePanel, onTaskViewModeChange } = renderToggle()
    fireEvent.click(screen.getByTestId('header-view-rotator'))
    expect(onToggleActivePanel).toHaveBeenCalledWith('chat')
    expect(onTaskViewModeChange).not.toHaveBeenCalled()
  })

  it('messages → board leaves chat and switches to the board', () => {
    const { onToggleActivePanel, onTaskViewModeChange } = renderToggle({ activePanel: 'chat' })
    const rotator = screen.getByTestId('header-view-rotator')
    expect(rotator).toHaveAttribute('data-next', 'board')
    fireEvent.click(rotator)
    expect(onToggleActivePanel).toHaveBeenCalledWith('tasks')
    expect(onTaskViewModeChange).toHaveBeenCalledWith('board')
  })

  it('board → list wraps around', () => {
    const { onToggleActivePanel, onTaskViewModeChange } = renderToggle({ taskViewMode: 'board' })
    const rotator = screen.getByTestId('header-view-rotator')
    expect(rotator).toHaveAttribute('data-next', 'list')
    fireEvent.click(rotator)
    expect(onTaskViewModeChange).toHaveBeenCalledWith('list')
    expect(onToggleActivePanel).not.toHaveBeenCalled()
  })

  it('with no board it flips between list and messages', () => {
    const { onToggleActivePanel, onTaskViewModeChange } = renderToggle({
      hasProjectBoard: false,
      activePanel: 'chat',
    })
    const rotator = screen.getByTestId('header-view-rotator')
    expect(rotator).toHaveAttribute('data-next', 'list')
    fireEvent.click(rotator)
    expect(onToggleActivePanel).toHaveBeenCalledWith('tasks')
    expect(onTaskViewModeChange).not.toHaveBeenCalled()
  })

  it('draws the wider List/Board control for a pointer and the rotator for touch (ADEV-850, B13)', () => {
    const original = window.matchMedia
    try {
      renderToggle({ isOneColumn: false })
      expect(screen.getByTestId('header-list-board-toggle')).toBeInTheDocument()
      expect(screen.queryByTestId('header-view-rotator')).not.toBeInTheDocument()
      cleanup()

      window.matchMedia = ((query: string) => ({
        matches: query === '(pointer: coarse)',
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      })) as unknown as typeof window.matchMedia
      renderToggle({ isOneColumn: false })
      expect(screen.queryByTestId('header-list-board-toggle')).not.toBeInTheDocument()
      expect(screen.getByTestId('header-view-rotator')).toHaveAttribute('data-next', 'board')
    } finally {
      window.matchMedia = original
    }
  })
})

describe('desktop view picker is a dropdown (ADEV-928)', () => {
  it('shows the current view, and choosing Board from the menu switches to it', async () => {
    const { onTaskViewModeChange } = renderToggle({ isOneColumn: false, chatAvailable: false })
    // The menu is a lazy chunk; let it resolve so the click lands on the real trigger.
    await act(async () => {
      await import('@/components/TaskManager/Header/ViewPickerMenu')
    })
    const trigger = screen.getByTestId('header-list-board-toggle')
    expect(trigger).toHaveAttribute('data-current', 'list')
    expect(screen.queryByTestId('header-view-option-board')).not.toBeInTheDocument()
    await userEvent.click(trigger)
    await userEvent.click(await screen.findByTestId('header-view-option-board'))
    expect(onTaskViewModeChange).toHaveBeenCalledWith('board')
  })
})
