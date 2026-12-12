/**
 * @vitest-environment jsdom
 *
 * ADEV-847 (ADEV-842 follow-up): with the desktop sidebar collapsed, its "Show sidebar" toggle sat
 * ahead of the list picture inside `.desktop-list-header-row`, pushing the picture off the checkbox
 * column and the title off the text column. As on iPad, where the sidebar button is in the toolbar
 * above the title, the toggle now has its own line above the header row, inset like the row so its
 * glyph centres over the checkboxes, and the row's picture and title stay put either way.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen, act } from '@testing-library/react'
import { ListHeaderSidebarToggle } from '@/components/TaskManager/MainContent/ListHeaderActions'
import { setSidebarCollapsed } from '@/hooks/task-manager/useSidebarCollapsed'

const css = readFileSync(join(process.cwd(), 'styles/components.css'), 'utf8')
const mainContent = readFileSync(join(process.cwd(), 'components/TaskManager/MainContent/MainContent.tsx'), 'utf8')

/** The declarations of the first rule whose selector list names `selector` exactly. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`(?:^|[},\\s])${escaped}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'm'))
  if (!match) throw new Error(`no rule for ${selector} in styles/components.css`)
  return match[1]
}

/** The JSX of each `.desktop-list-header-row` element, from its opening tag to its `</div>`. */
function headerRows(source: string): string[] {
  const rows: string[] = []
  let from = 0
  for (;;) {
    const start = source.indexOf('desktop-list-header-row', from)
    if (start < 0) return rows
    // the row's leading content: everything up to the title column that follows the picture
    const end = source.indexOf('text-left flex-1 min-w-0', start)
    rows.push(source.slice(start, end < 0 ? undefined : end))
    from = start + 1
  }
}

beforeEach(() => {
  window.localStorage.clear()
  act(() => setSidebarCollapsed(false))
})

describe('ADEV-847: the collapsed-sidebar toggle does not push the list header off its columns', () => {
  it('keeps the toggle out of both desktop header rows (list and system list)', () => {
    const rows = headerRows(mainContent)
    expect(rows.length).toBeGreaterThanOrEqual(2)
    for (const row of rows) {
      expect(row).not.toContain('<ListHeaderSidebarToggle')
    }
  })

  it('renders the toggle once, above the header rows', () => {
    const uses = mainContent.match(/<ListHeaderSidebarToggle\b/g) ?? []
    expect(uses).toHaveLength(1)
    expect(mainContent.indexOf('<ListHeaderSidebarToggle')).toBeLessThan(mainContent.indexOf('desktop-list-header-row'))
  })

  it('draws its own line only while the sidebar is collapsed', () => {
    const { rerender } = render(<ListHeaderSidebarToggle />)
    expect(screen.queryByTestId('list-header-sidebar-toggle')).toBeNull()
    act(() => setSidebarCollapsed(true))
    rerender(<ListHeaderSidebarToggle />)
    const line = screen.getByTestId('list-header-sidebar-toggle')
    expect(line.className).toContain('list-header-sidebar-toggle')
    expect(line.className).not.toMatch(/\bw-8\b/)
    expect(screen.getByRole('button', { name: 'Show sidebar' })).toBeInTheDocument()
  })

  it("insets the line like the header row and centres the glyph in the leading control's column", () => {
    const line = rule('.list-header-sidebar-toggle')
    expect(line).toContain('padding-left: calc(var(--hairline-width) + var(--row-padding-x))')
    expect(line).toMatch(/var\(--astrid-space-\d+\)/)
    const column = rule('.list-header-sidebar-toggle-column')
    expect(column).toContain('var(--astrid-size-comfortable-leading-control)')
    expect(column).toMatch(/justify-content:\s*center/)
  })
})
