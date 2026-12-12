/**
 * @vitest-environment jsdom
 *
 * ADEV-836: the web sidebar follows iOS (UI convergence audit ADEV-824, rows S1-S7).
 * iOS: ListRowView.swift (row), ListSidebarView.swift (My Tasks, headers, account bar).
 */
import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))

import { LeftSidebar } from '@/components/TaskManager/Sidebar/LeftSidebar'
import { ListItem } from '@/components/TaskManager/Sidebar/ListItem'

const list = {
  id: 'list-1',
  name: 'Groceries',
  description: '',
  color: '#000',
  privacy: 'PRIVATE' as const,
  createdAt: new Date(),
  updatedAt: new Date(),
  ownerId: 'u1',
  owner: { id: 'u1', email: 'u@example.com', name: 'Ada Lovelace', createdAt: new Date() },
  tasks: [],
  admins: [],
  members: [],
  listMembers: [],
  isFavorite: false,
} as any

function sidebarProps(overrides: Record<string, unknown> = {}): any {
  return {
    isMobile: false,
    showHamburgerMenu: false,
    showMobileSidebar: false,
    sidebarRef: { current: null },
    effectiveSession: { user: { id: 'u1', name: 'Ada Lovelace', email: 'u@example.com' } },
    lists: [list],
    publicLists: [],
    collaborativePublicLists: [],
    suggestedPublicLists: [],
    selectedListId: 'my-tasks',
    getFixedListTaskCountMemo: () => 7,
    getSavedFilterTaskCountMemo: () => 0,
    getTaskCountForListMemo: () => 3,
    setSelectedListId: vi.fn(),
    setShowMobileSidebar: vi.fn(),
    setShowAddListModal: vi.fn(),
    setShowPublicBrowser: vi.fn(),
    setShowSettingsPopover: vi.fn(),
    onTaskDropOnList: vi.fn(),
    onTaskDragEnter: vi.fn(),
    onTaskDragLeave: vi.fn(),
    onTaskDragOver: vi.fn(),
    onSelectSearch: vi.fn(),
    onLogoClick: vi.fn(),
    ...overrides,
  }
}

describe('ADEV-836: sidebar list row follows iOS', () => {
  it('S1: the list picture is a 12 px dot centred in the logo-wide icon column', () => {
    const { container } = render(
      <ListItem list={list} selectedListId="other" isMobile={false} taskCount={3} onClick={vi.fn()} />,
    )
    const icon = container.querySelector('img') as HTMLElement
    expect(icon.className).toContain('w-3')
    expect(icon.className).toContain('h-3')
    expect(icon.className).toContain('rounded-full')
    expect(icon.parentElement?.getAttribute('data-sidebar-icon-column')).toBe('true')
  })

  it('S2: the name is primary and keeps its weight, selected or not', () => {
    const { rerender } = render(
      <ListItem list={list} selectedListId="other" isMobile={false} taskCount={3} onClick={vi.fn()} />,
    )
    const name = () => screen.getByText('Groceries')
    const button = () => name().closest('button') as HTMLElement
    expect(name().className).toContain('text-theme-primary')
    expect(button().className).not.toContain('theme-text-secondary')
    expect(button().className).not.toContain('font-medium')

    rerender(<ListItem list={list} selectedListId="list-1" isMobile={false} taskCount={3} onClick={vi.fn()} />)
    expect(button().className).toContain('bg-theme-selected')
    expect(button().className).not.toContain('font-medium')
  })

  it("S3: the count is DS37's tertiary capsule", () => {
    render(<ListItem list={list} selectedListId="other" isMobile={false} taskCount={3} onClick={vi.fn()} />)
    expect(screen.getByText('3').className).toContain('board-header-badge')
  })
})

describe('ADEV-836: sidebar My Tasks, headers and account bar follow iOS', () => {
  it('S3/S4/S5: My Tasks selected is bg-selected, with an accent dot, a filter glyph and the same capsule', () => {
    const { container } = render(<LeftSidebar {...sidebarProps()} />)
    const row = screen.getByText('My Tasks').closest('button') as HTMLElement
    expect(row.className).toContain('bg-theme-selected')
    expect(row.className).not.toMatch(/(^|\s)bg-brand(\s|$)/)
    expect(row.querySelector('[data-sidebar-icon-column] .bg-brand.rounded-full')).not.toBeNull()
    expect(row.querySelector('svg.text-theme-muted')).not.toBeNull()
    expect(screen.getByText('7').className).toContain('board-header-badge')
    expect(container.querySelector('.theme-count-bg')).toBeNull()
  })

  it('S6: section headers are upper-case caption1 in secondary text', () => {
    render(<LeftSidebar {...sidebarProps()} />)
    const header = screen.getByText('Lists')
    expect(header.className).toContain('uppercase')
    expect(header.className).toContain('text-caption1')
    expect(header.className).toContain('text-theme-secondary')
    expect(header.className).not.toContain('opacity-50')
  })

  it('S7: the account bar is a 40 px circle with initials, and the gear is its own button', () => {
    const onNavigateSettings = vi.fn()
    render(<LeftSidebar {...sidebarProps({ onNavigateSettings })} />)

    const initials = screen.getByText('AL')
    const avatar = initials.closest('[data-slot="avatar"], span.relative') as HTMLElement | null
    expect(initials.closest('button')).not.toBeNull()
    expect((avatar ?? initials.parentElement!).className).toMatch(/w-10/)
    expect((avatar ?? initials.parentElement!).className).toMatch(/rounded-full/)

    const gear = screen.getByRole('button', { name: 'Settings' })
    expect(gear).not.toBe(initials.closest('button'))

    fireEvent.click(gear)
    expect(onNavigateSettings).toHaveBeenLastCalledWith('hub')
    fireEvent.click(initials.closest('button') as HTMLElement)
    expect(onNavigateSettings).toHaveBeenLastCalledWith('account')
  })
})
