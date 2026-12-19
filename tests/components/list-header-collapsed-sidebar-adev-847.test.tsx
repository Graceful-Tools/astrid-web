/**
 * @vitest-environment jsdom
 *
 * ADEV-965 (reverses ADEV-847): with the desktop sidebar collapsed, its "Show sidebar" toggle leads
 * the list header row, so the list picture and title shift right to make room instead of down onto
 * a line of their own.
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

/** The JSX of each `.desktop-list-header-row`, from its opening tag to the title column. */
function headerRows(source: string): string[] {
  const rows: string[] = []
  let from = 0
  for (;;) {
    const start = source.indexOf('desktop-list-header-row', from)
    if (start < 0) return rows
    const end = source.indexOf('text-left flex-1 min-w-0', start)
    rows.push(source.slice(start, end < 0 ? undefined : end))
    from = start + 1
  }
}

beforeEach(() => {
  window.localStorage.clear()
  act(() => setSidebarCollapsed(false))
})

describe('ADEV-965: the collapsed-sidebar toggle shifts the list header right, not down', () => {
  it('leads both desktop header rows (list and system list), ahead of the picture', () => {
    const rows = headerRows(mainContent)
    expect(rows.length).toBeGreaterThanOrEqual(2)
    for (const row of rows) {
      expect(row).toContain('<ListHeaderSidebarToggle')
      const picture = Math.max(row.indexOf('<ListHeaderImage'), row.indexOf('list-header-picture'))
      expect(row.indexOf('<ListHeaderSidebarToggle')).toBeLessThan(picture)
    }
  })

  it('renders nothing until the sidebar is collapsed, then a flex item of the row', () => {
    const { rerender } = render(<ListHeaderSidebarToggle />)
    expect(screen.queryByTestId('list-header-sidebar-toggle')).toBeNull()
    act(() => setSidebarCollapsed(true))
    rerender(<ListHeaderSidebarToggle />)
    expect(screen.getByTestId('list-header-sidebar-toggle').className).toContain('list-header-sidebar-toggle')
    expect(screen.getByRole('button', { name: 'Show sidebar' })).toBeInTheDocument()
  })

  it('sits in the row without a line of its own', () => {
    const toggle = rule('.list-header-sidebar-toggle')
    expect(toggle).toMatch(/flex:\s*none/)
    expect(toggle).not.toContain('margin-bottom')
  })
})
