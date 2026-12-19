/**
 * @vitest-environment jsdom
 *
 * ADEV-908: the "Lists" section collapses like Projects, and Add List is a small brand "+"
 * in its heading instead of a row.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: () => false }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))

import { LeftSidebar } from '@/components/TaskManager/Sidebar/LeftSidebar'

const props: any = {
  isMobile: false,
  showHamburgerMenu: false,
  showMobileSidebar: false,
  sidebarRef: { current: null },
  effectiveSession: { user: { id: 'u1', name: 'U', email: 'u@example.com' } },
  lists: [{ id: 'l1', name: 'Groceries', privacy: 'PRIVATE', ownerId: 'u1', listMembers: [], _count: { tasks: 0 } }],
  publicLists: [],
  collaborativePublicLists: [],
  suggestedPublicLists: [],
  selectedListId: 'my-tasks',
  getFixedListTaskCountMemo: () => 0,
  getSavedFilterTaskCountMemo: () => 0,
  getTaskCountForListMemo: () => 0,
  setSelectedListId: vi.fn(),
  setShowMobileSidebar: vi.fn(),
  setShowAddListModal: vi.fn(),
  setShowPublicBrowser: vi.fn(),
  setShowSettingsPopover: vi.fn(),
  onTaskDropOnList: vi.fn(),
  onTaskDragEnter: vi.fn(),
  onTaskDragLeave: vi.fn(),
  onTaskDragOver: vi.fn(),
}

beforeEach(() => {
  window.localStorage.clear()
})

describe('ADEV-908: the Lists section', () => {
  it('ADEV-908: collapses and expands, and the choice is remembered', () => {
    render(<LeftSidebar {...props} />)
    const toggle = screen.getByTestId('sidebar-lists-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Groceries')).toBeInTheDocument()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Groceries')).toBeNull()
    expect(window.localStorage.getItem('astrid.sidebarSectionHidden.lists')).toBe('1')

    fireEvent.click(toggle)
    expect(screen.getByText('Groceries')).toBeInTheDocument()
  })

  it('ADEV-908: Add List is a "+" in the heading that opens the modal', () => {
    render(<LeftSidebar {...props} />)
    const add = screen.getByTestId('sidebar-add-list')
    expect(add).toHaveAttribute('aria-label', 'Add List')
    expect(screen.queryByText('Add List')).toBeNull()
    fireEvent.click(add)
    expect(props.setShowAddListModal).toHaveBeenCalledWith(true)
  })

  it('ADEV-968: hiding Lists also hides Add List, like iOS', () => {
    render(<LeftSidebar {...props} />)
    fireEvent.click(screen.getByTestId('sidebar-lists-toggle'))
    expect(screen.queryByTestId('sidebar-add-list')).toBeNull()
    fireEvent.click(screen.getByTestId('sidebar-lists-toggle')) // the flag store outlives a test
  })

  it('ADEV-968: Favorites collapses like Lists and is remembered per device', () => {
    render(<LeftSidebar {...props} lists={[{ ...props.lists[0], id: 'f1', name: 'Starred', isFavorite: true }]} />)
    const toggle = screen.getByTestId('sidebar-favorites-toggle')
    expect(screen.getByText('Starred')).toBeInTheDocument()
    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Starred')).toBeNull()
    expect(window.localStorage.getItem('astrid.sidebarSectionHidden.favorites')).toBe('1')
    fireEvent.click(toggle) // the flag store outlives a test
  })

  it('ADEV-909: the Lists "+" sits in the trailing icon column, with the chevron on the count slot width', () => {
    render(<LeftSidebar {...props} />)
    // w-4 column + mr-2 puts its centre 48px from the right edge, like a row's shared/public icon and a project's "+".
    const slot = screen.getByTestId('sidebar-add-list').parentElement!
    expect(slot).toHaveClass('w-4', 'justify-center')
    expect(slot.parentElement).toHaveClass('mr-2')
    expect(screen.getByTestId('sidebar-lists-toggle')).toHaveClass('w-8')
  })
})
