/**
 * @vitest-environment jsdom
 *
 * ADEV-887: the sidebar's public sections showed 0 for every list because they
 * read _count.tasks, while GET /api/v1/public/lists sends taskCount.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: (key: string) => key === 'public_lists' }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))

// The public sections sit behind the public_lists flag (ADEV-884); this test is about what they show.
vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: () => true }) }))

import { LeftSidebar } from '@/components/TaskManager/Sidebar/LeftSidebar'

const owner = { id: 'owner', name: 'Owner', email: 'o@example.com' }
const mk = (id: string, name: string, publicListType: string, taskCount: number) => ({
  id, name, publicListType, taskCount, privacy: 'PUBLIC', owner, ownerId: 'owner',
  createdAt: new Date(), updatedAt: new Date(), listMembers: [],
})

const base: any = {
  isMobile: false, showHamburgerMenu: false, showMobileSidebar: false,
  sidebarRef: { current: null },
  effectiveSession: { user: { id: 'u1', name: 'U', email: 'u@example.com' } },
  lists: [], publicLists: [], selectedListId: 'my-tasks',
  getFixedListTaskCountMemo: () => 0, getSavedFilterTaskCountMemo: () => 0,
  getTaskCountForListMemo: () => 0,
  setSelectedListId: vi.fn(), setShowMobileSidebar: vi.fn(), setShowAddListModal: vi.fn(),
  setShowPublicBrowser: vi.fn(), setShowSettingsPopover: vi.fn(),
  onTaskDropOnList: vi.fn(), onTaskDragEnter: vi.fn(), onTaskDragLeave: vi.fn(), onTaskDragOver: vi.fn(),
}

describe('public list counts in the sidebar (ADEV-887)', () => {
  it('shows the API taskCount for collaborative and suggested public lists', () => {
    render(
      <LeftSidebar
        {...base}
        collaborativePublicLists={[mk('c1', 'Collab Seven', 'collaborative', 7)]}
        suggestedPublicLists={[mk('s1', 'Onboarding Six', 'copy_only', 6)]}
      />,
    )
    const row = (name: string) => screen.getByText(name).parentElement!.parentElement!.textContent
    expect(row('Collab Seven')).toContain('7')
    expect(row('Onboarding Six')).toContain('6')
  })
})
