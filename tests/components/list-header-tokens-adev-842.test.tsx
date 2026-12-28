/**
 * ADEV-842: the list header, quick-add and empty list from the tokens, as iOS draws them
 * (UI convergence audit ADEV-824 rows L11, L12/DS39, L13, L15, L17).
 *
 * Every value is read from a token (`var(--astrid-*)`), never typed (DESIGN_SYSTEM.md rule 2), so
 * the markup tests check the class that carries the rule and the stylesheet tests check that the
 * rule reads the token.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen } from '@testing-library/react'
import { buildTaskList } from '../fixtures/domain'
import { resetBrowserCoreRulesForTests } from '@/lib/core-rules/browser'
import * as composer from '@/lib/core-rules/composer-adapter'
import { loadCoreRulesFrom } from '@/lib/core-rules/wasm'
import { AddTaskInput } from '@/components/add-task-input'
import type { AddTaskInputProps } from '@/components/add-task-input'
import { AstridEmptyState } from '@/components/ui/astrid-empty-state'
import { ListHeaderImage } from '@/components/TaskManager/MainContent/ListHeaderImage'
import { TaskManagerHeader } from '@/components/TaskManager/Header/TaskManagerHeader'

const css = readFileSync(join(process.cwd(), 'styles/components.css'), 'utf8')

/** The declarations of the first rule whose selector list names `selector` exactly. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`(?:^|[},\\s])${escaped}\\s*(?:,[^{]*)?\\{([^}]*)\\}`, 'm'))
  if (!match) throw new Error(`no rule for ${selector} in styles/components.css`)
  return match[1]
}

const realResizeObserver = globalThis.ResizeObserver
beforeEach(() => {
  globalThis.ResizeObserver = class {
    constructor(private cb: ResizeObserverCallback) {}
    observe(el: Element) {
      this.cb([{ target: el, contentRect: { width: 260 } } as never], this as never)
    }
    unobserve() {}
    disconnect() {}
  } as never
})
afterEach(() => {
  globalThis.ResizeObserver = realResizeObserver
  resetBrowserCoreRulesForTests()
})

describe('ADEV-842 L11: the phone list header is the floating card with a headline title', () => {
  const headerProps = {
    isMobile: true,
    showHamburgerMenu: true,
    mobileView: 'list' as const,
    lists: [buildTaskList({ id: 'list-1', name: 'Groceries' })],
    selectedListId: 'list-1',
    selectedTask: null,
    effectiveSession: null,
    mobileSearchMode: false,
    searchValue: '',
    toggleMobileSidebar: vi.fn(),
    handleMobileBack: vi.fn(),
    onLogoClick: vi.fn(),
    handleMobileSearchStart: vi.fn(),
    handleMobileSearchEnd: vi.fn(),
    handleMobileSearchClear: vi.fn(),
    handleMobileSearchKeyDown: vi.fn(),
    onSearchChange: vi.fn(),
    setShowSettingsPopover: vi.fn(),
    onShowKeyboardShortcuts: vi.fn(),
  }

  it('draws the title through the headline class, not 16/500', () => {
    render(<TaskManagerHeader {...headerProps} />)
    const title = screen.getByText('Groceries')
    expect(title.className).toContain('list-header-title')
    expect(title.className).not.toMatch(/\btext-base\b|\bfont-medium\b/)
  })

  it('reads the headline size and weight from the tokens', () => {
    const decls = rule('.list-header-title')
    expect(decls).toContain('var(--astrid-type-comfortable-headline-size)')
    expect(decls).toContain('var(--astrid-type-comfortable-headline-weight)')
  })

  it('rounds the floating card at radius.lg, inset by the 8 spacing token', () => {
    const decls = rule('.app-header-mobile-floating')
    expect(decls).toContain('var(--astrid-radius-lg)')
    expect(decls).toContain('var(--astrid-space-8)')
    expect(decls).not.toMatch(/border-radius:\s*12px|margin:\s*8px/)
  })

  it('centres the menu glyph in a leading-control column over the checkboxes', () => {
    render(<TaskManagerHeader {...headerProps} />)
    const button = document.querySelector('[data-hamburger-button]') as HTMLElement
    const column = button.parentElement as HTMLElement
    expect(column.className).toContain('list-header-leading')
    expect(button.className).not.toMatch(/\bpl-1\.5\b|\bpr-1\b/)
    const decls = rule('.list-header-leading')
    expect(decls).toContain('var(--astrid-size-comfortable-leading-control)')
    expect(decls).toMatch(/justify-content:\s*center/)
  })

  it('ADEV-1169: a bar header (tablet) clears the row padding and sizes to the density', () => {
    const decls = rule('.list-header-leading-bar')
    expect(decls).toContain('var(--row-padding-x)')
    expect(decls).toContain('var(--board-leading-control)')
  })
})

describe('ADEV-842 L12/DS39: the desktop list picture sits in the leading control column', () => {
  it('draws the picture through the leading-column class, not a 64 px square', () => {
    render(<ListHeaderImage list={buildTaskList({ id: 'list-1', name: 'Groceries' })} />)
    const picture = screen.getByAltText('Groceries')
    expect(picture.className).toContain('list-header-picture')
    expect(picture.className).not.toMatch(/\bw-16\b|\bh-16\b/)
  })

  it('sizes the picture as a leading control and rounds it at radius.md', () => {
    const decls = rule('.list-header-picture')
    expect(decls).toContain('var(--astrid-size-comfortable-leading-control)')
    expect(decls).toContain('var(--astrid-radius-md)')
  })

  it('insets the header row to where a row draws its control, then the row gap', () => {
    const decls = rule('.desktop-list-header-row')
    // the row's own density-aware padding, so a comfortable (touch, 3-column) row and its header
    // move together; a fixed compact value left the header 4 px short there (PR #1327 review)
    expect(decls).toContain('var(--row-padding-x)')
    expect(decls).not.toContain('var(--astrid-layout-compact-row-padding-x)')
    expect(decls).toContain('var(--astrid-layout-compact-row-gap)')
    expect(rule(':root')).toContain('--row-padding-x: var(--astrid-layout-compact-row-padding-x)')
    expect(css).toContain('--row-padding-x: var(--astrid-layout-comfortable-row-padding-x)')
  })

  it('reads the desktop title from title3', () => {
    const decls = rule('.desktop-list-title')
    expect(decls).toContain('var(--astrid-type-comfortable-title3-size)')
    expect(decls).toContain('var(--astrid-type-comfortable-title3-weight)')
  })

  it('MainContent uses the classes for both the list and the system-list header', () => {
    const source = readFileSync(join(process.cwd(), 'components/TaskManager/MainContent/MainContent.tsx'), 'utf8')
    expect(source.match(/desktop-list-header-row/g)?.length).toBeGreaterThanOrEqual(2)
    expect(source.match(/desktop-list-title/g)?.length).toBeGreaterThanOrEqual(2)
  })
})

describe('ADEV-842 L13/L15: the quick-add field and its assignee face', () => {
  const base: AddTaskInputProps = {
    variant: 'inline',
    layoutType: '3-column',
    selectedListId: 'list-1',
    availableLists: [buildTaskList({ id: 'list-1', name: 'Groceries' })],
    availableUsers: [],
    quickTaskInput: '',
    setQuickTaskInput: vi.fn(),
    onCreateTask: vi.fn(),
    onKeyDown: vi.fn(),
    isSessionReady: true,
  }

  it('draws the field through the input class, not the tertiary fill', () => {
    const { container } = render(<AddTaskInput {...base} />)
    const field = container.querySelector('textarea') as HTMLTextAreaElement
    expect(field.className).toContain('quick-add-field')
    expect(field.className).not.toMatch(/\bbg-theme-tertiary\b/)
  })

  it('reads the field fill, hairline, radius and padding from the tokens', () => {
    const decls = rule('.quick-add-field')
    expect(decls).toContain('var(--astrid-input-bg)')
    expect(decls).toContain('var(--astrid-input-border)')
    // The radius, padding and hairline are core's composer tokens (ADEV-950).
    expect(decls).toContain('var(--astrid-layout-comfortable-composer-field-radius)')
    expect(decls).toContain('var(--astrid-layout-comfortable-composer-field-padding-y)')
    expect(decls).toContain('var(--astrid-layout-comfortable-composer-field-padding-x)')
    expect(decls).toContain('var(--astrid-layout-comfortable-composer-field-border-width)')
  })

  it("fills the 34 square with someone else's face, as the rows do", () => {
    // What a new task starts as is core's `quickAddDefaults` (ADEV-950), so the door has to be there.
    const core = loadCoreRulesFrom(join(process.cwd(), 'packages', 'astrid-rules'))
    resetBrowserCoreRulesForTests({ runJson: core.runJson, answers: kind => kind === 'quickAddDefaults' }, { composer })
    const ada = { id: 'u-ada', name: 'Ada Lovelace', email: 'ada@example.com', image: null }
    const list = buildTaskList({ id: 'list-1', name: 'Groceries', defaultAssigneeId: ada.id, defaultAssignee: ada as never })
    render(<AddTaskInput {...base} availableLists={[list]} availableUsers={[ada as never]} currentUser={{ id: 'me', name: 'Me', email: 'me@example.com' } as never} />)
    const initials = screen.getByText('AL')
    const avatar = initials.closest('[class*="w-leading-control"]') as HTMLElement
    expect(avatar).toBeTruthy()
    expect(avatar.className).toContain('h-leading-control')
    expect(document.querySelector('.w-6.h-6')).toBeNull()
  })
})

describe('ADEV-842 L17: the empty list is the art at its token size, centred, no arrow', () => {
  it('drops the bouncing "add a task" hint', () => {
    const { container } = render(<AstridEmptyState listType="personal" />)
    // emptyState.addTaskHint, the label over the arrow (exact match: the bubble's own copy says "add a task" too)
    expect(screen.queryByText('Add task')).toBeNull()
    expect(container.querySelector('.animate-bounce')).toBeNull()
  })

  it('sizes the art from the empty-art token, not a third of the width', () => {
    render(<AstridEmptyState listType="personal" />)
    const art = screen.getByTestId('empty-state-character').closest('.empty-state-art')
    expect(art).toBeTruthy()
    expect(document.querySelector('.w-1\\/3')).toBeNull()
    expect(rule('.empty-state-art')).toContain('var(--empty-art)')
  })

  it('centres the art and the bubble, 12 apart', () => {
    const { container } = render(<AstridEmptyState listType="personal" />)
    const row = container.querySelector('.empty-state-row') as HTMLElement
    expect(row).toBeTruthy()
    expect(row.className).not.toMatch(/\bitems-start\b|\bspace-x-4\b/)
    const decls = rule('.empty-state-row')
    expect(decls).toMatch(/align-items:\s*center/)
    expect(decls).toContain('var(--astrid-space-12)')
  })

  it('lets the bubble wrap long words beside the smallest art on a 320 px phone', () => {
    expect(rule('.empty-state-row')).toMatch(/overflow-wrap:\s*anywhere/)
    expect(rule('.empty-state-bubble')).toMatch(/min-width:\s*0/)
  })

  it("pads the bubble at its density's token", () => {
    const { container } = render(<AstridEmptyState listType="personal" />)
    expect(container.querySelector('.empty-state-bubble')).toBeTruthy()
    expect(rule('.empty-state-bubble')).toContain('var(--empty-bubble-padding)')
  })
})
