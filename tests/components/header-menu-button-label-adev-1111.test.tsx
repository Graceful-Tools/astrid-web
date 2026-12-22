import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'
import { TaskManagerHeader } from '@/components/TaskManager/Header/TaskManagerHeader'

/**
 * ADEV-1111 — the mobile menu button had no accessible name, so a screen reader announced an
 * unnamed button. It is now found by its label and still opens the sidebar.
 */
describe('mobile header menu button (ADEV-1111)', () => {
  it('has an accessible name and opens the sidebar when pressed', () => {
    const toggleMobileSidebar = vi.fn()
    render(
      <TaskManagerHeader
        isMobile
        showHamburgerMenu
        mobileView="list"
        lists={[buildTaskList({ id: 'list-1', name: 'Test List', color: '#blue' })]}
        selectedListId="list-1"
        selectedTask={null}
        effectiveSession={{ user: { id: 'user-1', email: 'test@example.com' } }}
        mobileSearchMode={false}
        searchValue=""
        toggleMobileSidebar={toggleMobileSidebar}
        handleMobileBack={vi.fn()}
        onLogoClick={vi.fn()}
        handleMobileSearchStart={vi.fn()}
        handleMobileSearchEnd={vi.fn()}
        handleMobileSearchClear={vi.fn()}
        handleMobileSearchKeyDown={vi.fn()}
        onSearchChange={vi.fn()}
        setShowSettingsPopover={vi.fn()}
        onShowKeyboardShortcuts={vi.fn()}
        isTaskDragActive={false}
        onHamburgerDragHover={vi.fn()}
      />
    )

    const button = screen.getByRole('button', { name: /open menu/i })
    expect(button.hasAttribute('data-hamburger-button')).toBe(true)
    fireEvent.click(button)
    expect(toggleMobileSidebar).toHaveBeenCalledTimes(1)
  })
})
