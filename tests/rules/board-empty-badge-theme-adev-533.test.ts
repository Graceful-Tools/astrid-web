import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

describe('ADEV-533: empty-column gear and hourglass follow the theme', () => {
  const css = readFileSync(join(process.cwd(), 'styles/components.css'), 'utf8')
  const rule = css.match(/\.board-empty-badge \{[^}]*\}/)?.[0] ?? ''

  it('takes its ink and patch from theme tokens, not fixed colours', () => {
    expect(rule).toContain('color: rgb(var(--astrid-text-primary))')
    expect(rule).toContain('background: rgb(var(--astrid-surface))')
    expect(rule).not.toMatch(/#[0-9a-f]{3,6}/i)
  })
})
