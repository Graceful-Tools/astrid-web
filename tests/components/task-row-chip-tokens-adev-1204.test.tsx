/**
 * @vitest-environment jsdom
 */

/**
 * ADEV-1204: a list or label chip on a task row is drawn from the DS43 chip
 * tokens: comfortable (10/4, 12 radius, 1px outline, 15px text) on touch,
 * compact (7/2, no outline) with a pointer.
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

/** The body of the first rule whose selector is exactly `selector`. */
function rule(source: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = source.match(new RegExp('(?:^|\\n)\\s*' + escaped + '\\s*\\{([^}]*)\\}'))
  return match ? match[1] : ''
}

describe('ADEV-1204: row chips read the chip tokens', () => {
  it('compact root: 7/2, no outline, row-meta gap 4', () => {
    const root = rule(css, ':root')
    expect(root).toContain('--row-chip-padding-x: var(--astrid-layout-compact-chip-padding-x)')
    expect(root).toContain('--row-chip-padding-y: var(--astrid-layout-compact-chip-padding-y)')
    expect(root).toContain('--row-chip-border-width: 0;')
    expect(root).toContain('--row-meta-gap: var(--astrid-layout-compact-row-meta-gap)')
  })

  it('touch root: comfortable chip tokens', () => {
    const at = css.indexOf('@media (pointer: coarse) {')
    const touch = rule(css.slice(at + '@media (pointer: coarse) {'.length), ':root')
    for (const t of ['padding-x', 'padding-y', 'radius', 'border-width']) {
      expect(touch).toContain('--row-chip-' + t + ': var(--astrid-layout-comfortable-chip-' + t + ')')
    }
    expect(touch).toContain('--row-chip-size: var(--astrid-type-comfortable-row-meta-size)')
    expect(touch).toContain('--row-meta-gap: var(--astrid-layout-comfortable-row-meta-gap)')
  })

  it('.task-row-chip draws from the variables', () => {
    const body = rule(css, '.task-row-chip')
    expect(body).toContain('padding: var(--row-chip-padding-y) var(--row-chip-padding-x)')
    expect(body).toContain('border-radius: var(--row-chip-radius)')
    expect(body).toContain('border-width: var(--row-chip-border-width)')
    expect(body).toContain('font-size: var(--row-chip-size)')
  })

  it('list chips use it, with the outline colour', () => {
    const task = {
      id: 't1', title: 'Row', completed: false, priority: 0, repeating: 'never',
      lists: [{ id: 'l1', name: 'Groceries', color: '#f00', privacy: 'PRIVATE' }],
    } as unknown as Task
    render(<TaskRowContent task={task} onToggleComplete={vi.fn()} onCopyPublic={vi.fn()} />)
    const chip = screen.getByTestId('task-row-list-chip')
    expect(chip.className).toContain('task-row-chip')
    expect(chip.className).toContain('theme-border')
    expect(chip.className).not.toMatch(/\brounded\b|px-1\.5|text-xs/)
  })
})
