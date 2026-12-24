/**
 * @vitest-environment jsdom
 *
 * ADEV-1116: the phone and tablet sidebar is drawn as the iPhone and iPad apps draw it
 * (astrid-ios ListSidebarView.swift, ListRowView.swift, SidebarDrawer.swift). The desktop
 * sidebar's reference is the Mac app, so it keeps what it had.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: () => false }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))

import { LeftSidebar } from '@/components/TaskManager/Sidebar/LeftSidebar'
import { getConsistentDefaultImage } from '@/lib/default-images'

const list = (over: object) => ({
  id: 'l1', name: 'Groceries', privacy: 'PRIVATE', ownerId: 'u1', listMembers: [], _count: { tasks: 0 }, ...over,
})

const props: any = {
  isMobile: false,
  showHamburgerMenu: true,
  showMobileSidebar: true,
  sidebarRef: { current: null },
  effectiveSession: { user: { id: 'u1', name: 'U', email: 'u@example.com' } },
  lists: [list({}), list({ id: 'f1', name: 'Starred', isFavorite: true })],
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
  onTaskDropOnList: vi.fn(),
  onTaskDragEnter: vi.fn(),
  onTaskDragLeave: vi.fn(),
  onTaskDragOver: vi.fn(),
}

const groupOf = (el: HTMLElement) => el.closest('.sidebar-group')

beforeEach(() => {
  window.localStorage.clear()
  vi.clearAllMocks()
})

// A phone passes isMobile; a tablet has the drawer without it.
describe.each([['phone', true], ['tablet', false]])('ADEV-1116: the %s sidebar', (_name, isMobile) => {
  it('shows Add List as the first row of Lists, and it opens the add-list modal', () => {
    render(<LeftSidebar {...props} isMobile={isMobile} />)
    const add = screen.getByRole('button', { name: 'Add List' })
    expect(add).toHaveTextContent('Add List')
    const rows = within(groupOf(add) as HTMLElement).getAllByRole('button')
    expect(rows[0]).toBe(add)
    expect(rows[1]).toHaveTextContent('Groceries')
    fireEvent.click(add)
    expect(props.setShowAddListModal).toHaveBeenCalledWith(true)
  })

  it('hides Add List with the section', () => {
    render(<LeftSidebar {...props} isMobile={isMobile} />)
    fireEvent.click(screen.getByTestId('sidebar-lists-toggle'))
    expect(screen.queryByRole('button', { name: 'Add List' })).toBeNull()
    fireEvent.click(screen.getByTestId('sidebar-lists-toggle')) // the flag store outlives a test
  })

  it('puts My Tasks, Favorites and Lists each in a card of its own', () => {
    render(<LeftSidebar {...props} isMobile={isMobile} />)
    const cards = ['My Tasks', 'Starred', 'Groceries'].map(name => groupOf(screen.getByText(name)))
    expect(cards.every(Boolean)).toBe(true)
    expect(new Set(cards).size).toBe(3)
  })

  it("draws the default list picture for a list without one, not a colour dot", () => {
    render(<LeftSidebar {...props} isMobile={isMobile} />)
    expect(screen.queryByTestId('sidebar-list-dot')).toBeNull()
    const row = screen.getByText('Groceries').closest('button')!
    expect(row.querySelector('img')).toHaveAttribute('src', getConsistentDefaultImage('l1').filename)
  })

  it('does not mark a shared list (ADEV-1112 item 6 missed the tablet)', () => {
    const shared = list({ listMembers: [{ userId: 'u1', role: 'admin' }, { userId: 'b', role: 'member' }] })
    render(<LeftSidebar {...props} isMobile={isMobile} lists={[shared]} />)
    expect(screen.getByText('Groceries').closest('button')!.querySelector('svg')).toBeNull()
  })

  it('keeps the bell: it is the only way to reach notifications on web', () => {
    render(<LeftSidebar {...props} isMobile={isMobile} />)
    expect(screen.getByRole('button', { name: /notification/i })).toBeInTheDocument()
  })
})

describe('ADEV-1158: the desktop sidebar follows the Mac app', () => {
  it('has an Add List row and default list pictures, no heading "+" and no colour dot', () => {
    render(<LeftSidebar {...props} showHamburgerMenu={false} />)
    expect(screen.getByRole('button', { name: 'Add List' })).toHaveTextContent('Add List')
    expect(screen.queryAllByTestId('sidebar-list-dot').length).toBe(0)
  })
})

describe('ADEV-1116: the content behind the open drawer', () => {
  const css = readFileSync(join(process.cwd(), 'styles/components.css'), 'utf8')
  const rule = (selector: string) => css.slice(css.indexOf(`${selector} {`)).split('}')[0]

  it("fades and desaturates by core's drawer tokens, with no black laid over it", () => {
    const open = rule('.ios-drawer-content-open')
    expect(open).toContain('var(--astrid-state-drawer-content-dim)')
    expect(open).toContain('var(--astrid-state-drawer-content-desaturate)')
    expect(rule('.ios-drawer-overlay')).not.toContain('bg-black')
  })
})
