/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1204 (astrid-core DS43): a row's list and label chips take the density's padding, corner,
 * outline and size from the tokens, and the line under the title the density's gap. Comfortable
 * (touch) is 10 x 4, 12 px corner, 1 px outline, 15 px text; compact (pointer) is 7 x 2, no outline.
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

function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = source.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))
  return match ? match[1] : ''
}

describe('ADEV-1204: row chips follow DS43', () => {
  it('draws .row-chip from the chip variables', () => {
    const body = rule(css, '.row-chip')
    expect(body).toContain('padding: var(--chip-padding-y) var(--chip-padding-x)')
    expect(body).toContain('border-radius: var(--chip-radius)')
    expect(body).toContain('border-width: var(--chip-border-width)')
    expect(body).toContain('font-size: var(--chip-size)')
    expect(rule(css, '.row-meta-line')).toContain('margin-top: var(--row-meta-gap)')
  })

  it('is compact with a pointer and comfortable on touch', () => {
    const root = rule(css, ':root')
    expect(root).toContain('--chip-padding-x: var(--astrid-layout-compact-chip-padding-x)')
    expect(root).toContain('--chip-border-width: 0;')
    expect(root).toContain('--row-meta-gap: var(--astrid-layout-compact-row-meta-gap)')
    const at = css.indexOf('@media (pointer: coarse) {')
    const coarse = rule(css.slice(at + '@media (pointer: coarse) {'.length), ':root')
    expect(coarse).toContain('--chip-padding-x: var(--astrid-layout-comfortable-chip-padding-x)')
    expect(coarse).toContain('--chip-padding-y: var(--astrid-layout-comfortable-chip-padding-y)')
    expect(coarse).toContain('--chip-radius: var(--astrid-layout-comfortable-chip-radius)')
    expect(coarse).toContain('--chip-border-width: var(--astrid-layout-comfortable-chip-border-width)')
    expect(coarse).toContain('--chip-size: var(--astrid-type-comfortable-row-meta-size)')
    expect(coarse).toContain('--row-meta-gap: var(--astrid-layout-comfortable-row-meta-gap)')
  })

  it('renders list and label chips as .row-chip with an outline colour', () => {
    const task = {
      id: 't1', title: 'T', completed: false, priority: 0, repeating: 'never',
      lists: [
        { id: 'l1', name: 'Work', color: '#f00', listType: 'regular' },
        { id: 'b1', name: 'Bug', color: '#0f0', listType: 'label' },
      ],
    } as unknown as Task
    render(<TaskRowContent task={task} onToggleComplete={vi.fn()} onCopyPublic={vi.fn()} />)
    for (const [text, testid] of [['Work', 'task-row-list-chip'], ['Bug', 'task-row-label-chip']]) {
      const chip = screen.getByText(text).closest(`[data-testid="${testid}"]`) as HTMLElement
      expect(chip.className).toContain('row-chip')
      expect(chip.className).toContain('theme-border')
      expect(chip.className).not.toMatch(/\b(px-1\.5|py-0|rounded|text-xs)\b/)
    }
  })
})
