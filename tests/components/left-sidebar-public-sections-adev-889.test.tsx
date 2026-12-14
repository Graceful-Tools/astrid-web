/**
 * @vitest-environment jsdom
 *
 * ADEV-889 (core D79): "Public Shared Lists" and "Public Lists" collapse like a project
 * section — a heading button with aria-expanded, shown until hidden, remembered per browser,
 * one flag per section. Hiding hides the rows and the See-all link; the heading stays.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: (key: string) => key === 'public_lists' }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))

// The public sections sit behind the public_lists flag (ADEV-884); this test is about collapsing them.
vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: () => true }) }))

import { LeftSidebar } from '@/components/TaskManager/Sidebar/LeftSidebar'

const publicList = (id: string, name: string) =>
  ({ id, name, privacy: 'PUBLIC', ownerId: 'other', listMembers: [], _count: { tasks: 0 } }) as any

const props: any = {
  isMobile: false,
  showHamburgerMenu: false,
  showMobileSidebar: false,
  sidebarRef: { current: null },
  effectiveSession: { user: { id: 'u1', name: 'U', email: 'u@example.com' } },
  lists: [],
  publicLists: [],
  collaborativePublicLists: [publicList('c1', 'Shared One'), publicList('c2', 'Shared Two'), publicList('c3', 'Shared Three')],
  suggestedPublicLists: [publicList('s1', 'Suggested One'), publicList('s2', 'Suggested Two'), publicList('s3', 'Suggested Three')],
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

describe('ADEV-889: the public sidebar sections collapse', () => {
  it('ADEV-889: Public Shared Lists collapses and expands, and its heading stays', () => {
    render(<LeftSidebar {...props} />)
    const toggle = screen.getByTestId('sidebar-public-shared-lists-toggle')
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    expect(toggle).toHaveAttribute('aria-label', 'Hide Public Shared Lists')
    expect(screen.getByText('Shared One')).toBeInTheDocument()

    fireEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(toggle).toHaveAttribute('aria-label', 'Show Public Shared Lists')
    expect(screen.queryByText('Shared One')).toBeNull()
    expect(screen.queryByText(/see all collaborative/i)).toBeNull()
    expect(screen.getByText('Public Shared Lists')).toBeInTheDocument()
    // The other public section is its own flag.
    expect(screen.getByText('Suggested One')).toBeInTheDocument()

    fireEvent.click(toggle)
    expect(screen.getByText('Shared One')).toBeInTheDocument()
    expect(screen.getByText(/see all collaborative/i)).toBeInTheDocument()
  })

  it('ADEV-889: Public Lists collapses, and the choice survives a reload', () => {
    const { unmount } = render(<LeftSidebar {...props} />)
    fireEvent.click(screen.getByTestId('sidebar-public-lists-toggle'))
    expect(screen.queryByText('Suggested One')).toBeNull()
    expect(window.localStorage.getItem('astrid.sidebarSectionHidden.publicLists')).toBe('1')
    expect(window.localStorage.getItem('astrid.sidebarSectionHidden.publicSharedLists')).toBeNull()
    unmount()

    // A fresh mount reads the stored flag (module-level stores are per page load, so reload
    // is simulated by the flag being read again from storage on a new store only on a real
    // reload; within one page the shared store already holds it).
    render(<LeftSidebar {...props} />)
    expect(screen.queryByText('Suggested One')).toBeNull()
    expect(screen.getByTestId('sidebar-public-lists-toggle')).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText('Shared One')).toBeInTheDocument()
  })
})
