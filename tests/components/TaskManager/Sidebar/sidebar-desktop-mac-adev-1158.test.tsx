/**
 * @vitest-environment jsdom
 *
 * ADEV-1158: the desktop sidebar is drawn as the Mac app draws it (astrid-ios MacRootView.swift
 * `sidebarSection`, MacListIcon.swift, MacLayout.sidebarIdealWidth): Add List is the first row of
 * Lists, a list without a picture shows its default one, and with a mouse the rows and the
 * sidebar itself are the Mac's size. An iPad on its side is as wide, so touch keeps its size.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import postcss, { type AtRule, type Rule } from 'postcss'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'

vi.mock('@/contexts/feature-flag-context', () => ({ useFeatureFlags: () => ({ isEnabled: () => false }) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))

import { LeftSidebar } from '@/components/TaskManager/Sidebar/LeftSidebar'
import { getConsistentDefaultImage } from '@/lib/default-images'
import { boardFitsBesideChat, BOARD_SIDEBAR_WIDTH, BOARD_SIDEBAR_WIDTH_WITH_A_MOUSE } from '@/lib/board-chat-fit'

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
  onTaskDropOnList: vi.fn(),
  onTaskDragEnter: vi.fn(),
  onTaskDragLeave: vi.fn(),
  onTaskDragOver: vi.fn(),
}

const css = postcss.parse(readFileSync(join(process.cwd(), 'styles/components.css'), 'utf8'))

/** Every value `prop` takes for `selector`, by the media queries it sits in ("" is everywhere). */
function valuesOf(selector: string, prop: string): Record<string, string> {
  const found: Record<string, string> = {}
  css.walkRules(rule => {
    if (!rule.selectors.includes(selector)) return
    const media: string[] = []
    for (let node = (rule as Rule).parent; node && node.type !== 'root'; node = node.parent as typeof node) {
      if (node.type === 'atrule' && (node as AtRule).name === 'media') media.unshift((node as AtRule).params)
    }
    rule.walkDecls(prop, decl => { found[media.join(' ')] = decl.value })
  })
  return found
}

beforeEach(() => {
  window.localStorage.clear()
  vi.clearAllMocks()
})

describe('ADEV-1158: what the desktop sidebar shows', () => {
  it('has Add List as the first row of Lists, and no "+" in the heading', () => {
    render(<LeftSidebar {...props} />)
    const add = screen.getByRole('button', { name: 'Add List' })
    expect(add).toHaveTextContent('Add List')
    const rows = within(add.closest('.sidebar-group') as HTMLElement).getAllByRole('button')
    expect(rows[0]).toBe(add)
    expect(rows[1]).toHaveTextContent('Groceries')
    fireEvent.click(add)
    expect(props.setShowAddListModal).toHaveBeenCalledWith(true)
  })

  it('draws the default picture for a list without one, not a colour dot', () => {
    render(<LeftSidebar {...props} />)
    const row = screen.getByText('Groceries').closest('button')!
    expect(row.querySelector('img')).toHaveAttribute('src', getConsistentDefaultImage('l1').filename)
  })
})

describe('ADEV-1158: how large the desktop sidebar is', () => {
  it('gives every row the height class', () => {
    render(<LeftSidebar {...props} />)
    for (const name of ['My Tasks', 'Add List', 'Groceries']) {
      expect(screen.getByText(name).closest('button')).toHaveClass('sidebar-row')
    }
  })

  it('sizes rows and the sidebar from the compact tokens, with a mouse only', () => {
    expect(valuesOf('.app-sidebar .sidebar-row', 'height')).toEqual({ '(pointer: fine)': 'var(--picker-row-min-height)' })
    expect(valuesOf('.app-container', '--sidebar-width')).toEqual({
      '': '320px',
      '(pointer: fine)': 'var(--astrid-layout-compact-sidebar-min-width)',
    })
    expect(valuesOf('.app-sidebar', 'width')).toEqual({ '': 'var(--sidebar-width)' })
  })

  it('tells the board how much room the narrower sidebar leaves beside the messages', () => {
    const tokens = readFileSync(join(process.cwd(), 'packages/astrid-design/astrid-tokens.css'), 'utf8')
    expect(tokens).toContain(`--astrid-layout-compact-sidebar-min-width: ${BOARD_SIDEBAR_WIDTH_WITH_A_MOUSE}px`)
    const viewportWidth = 4 * 250 + 3 * 12 + 320 + BOARD_SIDEBAR_WIDTH_WITH_A_MOUSE
    expect(boardFitsBesideChat({ viewportWidth, columnCount: 4, sidebarWidth: BOARD_SIDEBAR_WIDTH_WITH_A_MOUSE })).toBe(true)
    expect(boardFitsBesideChat({ viewportWidth, columnCount: 4, sidebarWidth: BOARD_SIDEBAR_WIDTH })).toBe(false)
  })
})
