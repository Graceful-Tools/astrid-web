/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-835 (task a08797b5): web's task row follows iOS, from the tokens
 * (UI convergence audit ADEV-824, rows L1, L4-L7, L9, L10 and DS38).
 *
 * - L1  the title is `type.<density>.row-title` (14/500 compact, 19/500 comfortable)
 * - L4  the padding is `layout.<density>.row-padding-*`
 * - L5  no row shadow; the hairline border stays (DS20)
 * - L6  Dark's selected fill is `surface-hover`, Ocean's is `surface`
 * - L7  a completed row keeps its fill (DS18)
 * - L9  a label is the neutral chip, its tag glyph in the label colour
 * - L10 two chips, then "+N", on desktop as on a phone
 * - DS38 the assignee fallback is initials, in semibold
 */
import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render, screen } from '@testing-library/react'
import type { Task } from '@/types/task'

vi.mock('@/contexts/feature-flag-context', () => ({
  useFeatureFlags: () => ({ isEnabled: () => true }),
}))

import { TaskRowContent } from '@/components/task-row-content'

const css = readFileSync(join(process.cwd(), 'styles', 'components.css'), 'utf8')
const dark = readFileSync(join(process.cwd(), 'styles', 'themes', 'dark-theme.css'), 'utf8')
const ocean = readFileSync(join(process.cwd(), 'styles', 'themes', 'ocean-theme.css'), 'utf8')
const taskRow = readFileSync(
  join(process.cwd(), 'components', 'TaskManager', 'MainContent', 'TaskRow.tsx'),
  'utf8',
)

/** The body of the first rule whose selector is exactly `selector`. */
function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = source.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))
  return match ? match[1] : ''
}

function coarseRoot(): string {
  const at = css.indexOf('@media (pointer: coarse) {')
  expect(at).toBeGreaterThan(-1)
  return rule(css.slice(at + '@media (pointer: coarse) {'.length), ':root')
}

const base = {
  id: 't1',
  title: 'Row task',
  completed: false,
  priority: 0,
  repeating: 'never',
  lists: [],
} as unknown as Task

function renderRow(task: Partial<Task>, props: { isMobile?: boolean; currentUserId?: string } = {}) {
  return render(
    <TaskRowContent
      task={{ ...base, ...task } as Task}
      onToggleComplete={vi.fn()}
      onCopyPublic={vi.fn()}
      {...props}
    />,
  )
}

describe('L1: the row title reads type.<density>.row-title (ADEV-835)', () => {
  it('sizes .task-title from the density variables', () => {
    const body = rule(css, '.task-title')
    expect(body).toContain('font-size: var(--row-title-size)')
    expect(body).toContain('font-weight: var(--row-title-weight)')
  })

  it('is compact with a pointer and comfortable on touch', () => {
    const root = rule(css, ':root')
    expect(root).toContain('--row-title-size: var(--astrid-type-compact-row-title-size)')
    expect(root).toContain('--row-title-weight: var(--astrid-type-compact-row-title-weight)')
    const coarse = coarseRoot()
    expect(coarse).toContain('--row-title-size: var(--astrid-type-comfortable-row-title-size)')
    expect(coarse).toContain('--row-title-weight: var(--astrid-type-comfortable-row-title-weight)')
  })

  it('types no size of its own on a phone', () => {
    renderRow({ title: 'Phone row' }, { isMobile: true })
    const title = screen.getByText('Phone row')
    expect(title.className).not.toMatch(/\btext-(base|sm|lg)\b/)
    expect(title.className).not.toMatch(/\bfont-medium\b/)
  })
})

describe('L4 and L5: row padding from the tokens, no shadow (ADEV-835)', () => {
  it('pads .task-card from layout.<density>.row-padding-*', () => {
    const body = rule(css, '.task-card')
    expect(body).toContain('padding: var(--row-padding-y) var(--row-padding-x)')
    const root = rule(css, ':root')
    expect(root).toContain('--row-padding-x: var(--astrid-layout-compact-row-padding-x)')
    expect(root).toContain('--row-padding-y: var(--astrid-layout-compact-row-padding-y)')
    const coarse = coarseRoot()
    expect(coarse).toContain('--row-padding-x: var(--astrid-layout-comfortable-row-padding-x)')
    expect(coarse).toContain('--row-padding-y: var(--astrid-layout-comfortable-row-padding-y)')
  })

  it('draws no shadow on a row', () => {
    expect(rule(css, '.task-card')).not.toMatch(/box-shadow:\s*var\(--astrid-shadow/)
  })

  it("keeps Light's row edge visible as a border-colour hairline", () => {
    const light = readFileSync(join(process.cwd(), 'styles', 'themes', 'light-theme.css'), 'utf8')
    expect(rule(light, '.light .task-card')).toContain('border-color: rgb(var(--astrid-border))')
  })

  it('types no padding on the phone row class', () => {
    expect(rule(css, '.mobile-task-item')).not.toMatch(/\bp-\d/)
  })
})

describe('L6: Dark and Ocean select with a surface token (ADEV-835)', () => {
  it('Dark fills a selected row with surface-hover', () => {
    expect(rule(dark, '.dark .task-row-selected')).toContain(
      'background-color: rgb(var(--astrid-surface-hover)) !important',
    )
  })

  it('Ocean fills a selected row with the surface', () => {
    expect(rule(ocean, '.ocean .task-row-selected')).toContain(
      'background-color: rgb(var(--astrid-surface)) !important',
    )
  })
})

describe('L7: a completed row keeps its fill (ADEV-835, DS18)', () => {
  it('gives a completed row no hover fill of its own', () => {
    expect(taskRow).not.toMatch(/task-row-completed theme-bg-hover/)
  })
})

describe('L9 and L10: neutral chips, two and then "+N" (ADEV-835)', () => {
  const lists = [
    { id: 'bug', name: 'Bug', color: '#ff0000', listType: 'label' },
    { id: 'work', name: 'Work', color: '#00ff00', listType: 'regular' },
    { id: 'home', name: 'Home', color: '#0000ff', listType: 'regular' },
    { id: 'play', name: 'Play', color: '#ff00ff', listType: 'regular' },
  ]

  it('draws a label as the neutral chip with its glyph in the label colour', () => {
    renderRow({ lists } as unknown as Task)
    const chip = screen.getByText('Bug').closest('[data-testid="task-row-label-chip"]') as HTMLElement
    expect(chip).not.toBeNull()
    expect(chip.className).toContain('theme-bg-secondary')
    expect(chip.getAttribute('style') ?? '').not.toContain('background')
    const glyph = chip.querySelector('svg') as SVGElement
    expect(glyph).not.toBeNull()
    expect(glyph.getAttribute('style') ?? glyph.getAttribute('color') ?? '').toMatch(/#ff0000|rgb\(255, 0, 0\)/)
  })

  it('draws a list chip neutral, not in the list colour', () => {
    renderRow({ lists } as unknown as Task)
    const chip = screen.getByText('Work').closest('[data-testid="task-row-list-chip"]') as HTMLElement
    expect(chip).not.toBeNull()
    expect(chip.className).toContain('theme-bg-secondary')
    expect(chip.getAttribute('style') ?? '').not.toContain('background')
  })

  it.each([false, true])('shows two chips and "+N" for the rest (isMobile %s)', (isMobile) => {
    renderRow({ lists } as unknown as Task, { isMobile })
    expect(screen.getByText('Bug')).toBeTruthy()
    expect(screen.getByText('Work')).toBeTruthy()
    expect(screen.queryByText('Home')).toBeNull()
    expect(screen.queryByText('Play')).toBeNull()
    expect(screen.getByText('+2')).toBeTruthy()
  })

  it('shows no "+N" when two or fewer chips', () => {
    renderRow({ lists: lists.slice(0, 2) } as unknown as Task)
    expect(screen.queryByText(/^\+\d/)).toBeNull()
  })
})

describe('DS38: the assignee fallback is initials in semibold (ADEV-835)', () => {
  it('draws "JP" for Jon Paris, not "Jo"', () => {
    renderRow(
      { assigneeId: 'someone', assignee: { id: 'someone', name: 'Jon Paris', email: 'j@example.com' } } as unknown as Task,
      { currentUserId: 'me' },
    )
    const fallback = screen.getByText('JP')
    expect(fallback.className).toContain('font-semibold')
    expect(screen.queryByText('Jo')).toBeNull()
  })
})
