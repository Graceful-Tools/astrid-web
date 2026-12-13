/**
 * @vitest-environment jsdom
 *
 * ADEV-884: with `public_lists` off the sidebar draws neither public section and
 * nothing opens the public browser.
 */
import React from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
const isEnabled = vi.hoisted(() => vi.fn())
vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled }) }))

import { LeftSidebar } from '@/components/TaskManager/Sidebar/LeftSidebar'

const publicList = (id: string, name: string) => ({
  id, name, description: '', color: '#ff0000', privacy: 'PUBLIC', ownerId: 'other',
  createdAt: new Date(), updatedAt: new Date(), tasks: [], admins: [], members: [], listMembers: [], isFavorite: false,
})
// Three of each, so the "see all" links that open the browser would show.
const three = (prefix: string) => [1, 2, 3].map(n => publicList(`${prefix}${n}`, `${prefix} list ${n}`))

function props(): any {
  return {
    isMobile: false, showHamburgerMenu: false, showMobileSidebar: false, sidebarRef: { current: null },
    effectiveSession: { user: { id: 'u1', name: 'U', email: 'u@example.com' } },
    lists: [], publicLists: [],
    collaborativePublicLists: three('Collab'), suggestedPublicLists: three('Suggested'),
    selectedListId: 'my-tasks',
    getFixedListTaskCountMemo: () => 0, getSavedFilterTaskCountMemo: () => 0, getTaskCountForListMemo: () => 0,
    setSelectedListId: vi.fn(), setShowMobileSidebar: vi.fn(), setShowAddListModal: vi.fn(),
    setShowPublicBrowser: vi.fn(), setShowSettingsPopover: vi.fn(),
    onTaskDropOnList: vi.fn(), onTaskDragEnter: vi.fn(), onTaskDragLeave: vi.fn(), onTaskDragOver: vi.fn(),
    onSelectSearch: vi.fn(), onLogoClick: vi.fn(),
  }
}

describe('ADEV-884 LeftSidebar public sections', () => {
  beforeEach(() => isEnabled.mockReset())

  it('draws both public sections when the flag is on', () => {
    isEnabled.mockImplementation((key: string) => key === 'public_lists')
    render(<LeftSidebar {...props()} />)
    expect(screen.getByText('Collab list 1')).toBeInTheDocument()
    expect(screen.getByText('Suggested list 1')).toBeInTheDocument()
  })

  it('draws neither section, and no link to the browser, when the flag is off', () => {
    isEnabled.mockReturnValue(false)
    render(<LeftSidebar {...props()} />)
    expect(screen.queryByText('Collab list 1')).toBeNull()
    expect(screen.queryByText('Suggested list 1')).toBeNull()
    expect(screen.queryByText(/see all/i)).toBeNull()
  })
})
