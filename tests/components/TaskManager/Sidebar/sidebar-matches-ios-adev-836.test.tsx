import { readFileSync } from 'fs'
import { join } from 'path'
import { render, screen } from '@testing-library/react'
import { vi, describe, it, expect } from 'vitest'
import { ListItem } from '@/components/TaskManager/Sidebar/ListItem'

// ADEV-836 (audit ADEV-824 S1-S7): the sidebar follows iOS's ListRowView.
const list = {
  id: 'list-1',
  name: 'Groceries',
  description: '',
  color: '#ff0000',
  privacy: 'PRIVATE' as const,
  createdAt: new Date(),
  updatedAt: new Date(),
  ownerId: 'o',
  owner: { id: 'o', email: 'o@example.com', name: 'Owner', createdAt: new Date() },
  tasks: [],
  admins: [],
  members: [],
  listMembers: [],
  isFavorite: false,
}

const sidebarSource = readFileSync(
  join(process.cwd(), 'components/TaskManager/Sidebar/LeftSidebar.tsx'),
  'utf8'
)

const renderItem = (selectedListId: string) =>
  render(
    <ListItem list={list} selectedListId={selectedListId} isMobile={false} taskCount={4} onClick={vi.fn()} />
  )

describe('ADEV-836 sidebar matches iOS', () => {
  it('S1: a list without a picture shows its default picture (ADEV-1158) in a fixed icon column', () => {
    const { container } = renderItem('other')
    expect(screen.queryByTestId('sidebar-list-dot')).toBeNull()
    const picture = container.querySelector('img')!
    expect(picture.className).toContain('w-4')
    expect(picture.parentElement?.getAttribute('data-testid')).toBe('sidebar-icon-column')
  })

  it('S2: the name is primary and keeps its weight when selected', () => {
    const selected = renderItem('list-1')
    expect(screen.getByText('Groceries').className).toContain('text-theme-primary')
    const selectedClass = screen.getByRole('button').className
    expect(selectedClass).toContain('bg-theme-selected')
    selected.unmount()
    renderItem('other')
    const plain = screen.getByRole('button').className
    // The weight is the button's own, never a selection class.
    expect(selectedClass.includes('font-medium')).toBe(plain.includes('font-medium'))
  })

  it('S3: the count is the DS37 capsule', () => {
    renderItem('other')
    expect(screen.getByText('4').className).toContain('board-header-badge')
  })

  it('S4/S5: My Tasks is bg-selected, not bg-brand, with an accent dot and filter glyph', () => {
    const block = sidebarSource.slice(sidebarSource.indexOf('{/* My Tasks */}'), sidebarSource.indexOf('{/* Favorites */}'))
    expect(block).not.toContain('text-brand-foreground')
    expect(block).toContain('bg-theme-selected')
    expect(block).not.toContain('ListFilter') // ADEV-907
    expect(block).toContain('my-tasks-dot')
    expect(block).toContain('<Pill')
  })

  it('S6: section headers are caption1, secondary, as written at every size class, as the Mac is (ADEV-1139)', () => {
    const css = readFileSync(join(process.cwd(), 'styles/components.css'), 'utf8')
    expect(css).not.toMatch(/\.sidebar-section-title\s*\{[^}]*text-transform/)
    expect(sidebarSource).not.toContain('text-caption2 font-medium opacity-50')
    expect(sidebarSource.match(/\$\{SECTION_HEADER\}|SECTION_HEADER/g)!.length).toBeGreaterThanOrEqual(5)
    // One shared constant, so project names wear it too (ADEV-893).
    expect(readFileSync(join(process.cwd(), 'components/TaskManager/Sidebar/SidebarIconColumn.tsx'), 'utf8'))
      .toContain('text-caption1 font-medium text-theme-secondary sidebar-section-title')
    expect(readFileSync(join(process.cwd(), 'components/TaskManager/Sidebar/ProjectsSection.tsx'), 'utf8'))
      .toContain('SIDEBAR_SECTION_HEADER')
  })

  it('S7: the account bar is a 40 circle with initials and a separate gear', () => {
    const footer = sidebarSource.slice(sidebarSource.indexOf('Fixed Footer'))
    expect(footer).toContain('getInitials')
    expect(footer).toContain('w-10 h-10 rounded-full')
    expect(sidebarSource).toContain("onNavigateSettings('account')")
    expect(footer).toContain('data-testid="sidebar-gear"')
  })
})

describe('ADEV-1112 item 6: shared-list mark', () => {
  const shared = { ...list, listMembers: [{ userId: 'a', role: 'member' }, { userId: 'b', role: 'member' }] } as never
  it('is drawn on the wide layout and not on phone or tablet', () => {
    const wide = render(<ListItem list={shared} selectedListId="x" isMobile={false} taskCount={1} onClick={vi.fn()} />)
    const wideIcons = wide.container.querySelectorAll('svg').length
    wide.unmount()
    const compact = render(<ListItem list={shared} selectedListId="x" isMobile taskCount={1} onClick={vi.fn()} />)
    expect(compact.container.querySelectorAll('svg').length).toBeLessThan(wideIcons)
  })
})

// ADEV-964: a list's picture was shrunk to a 12 px dot-size and read as missing.
describe('ADEV-964 list image in the sidebar', () => {
  it('shows the list picture at a visible size in the icon column', () => {
    const { container } = render(
      <ListItem list={{ ...list, imageUrl: 'https://example.com/pic.png' }} selectedListId="other" isMobile={false} taskCount={4} onClick={vi.fn()} />
    )
    const img = container.querySelector('img') as HTMLImageElement
    expect(img.getAttribute('src')).toBe('https://example.com/pic.png')
    expect(img.className).toContain('w-5')
    expect(img.className).not.toContain('w-3')
  })
})
