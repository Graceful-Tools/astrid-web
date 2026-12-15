/**
 * RULE — the TaskManager shell's first load does not carry Radix Popover (ADEV-911).
 *
 * The notification bell sits in the sidebar of every TaskManager route, closed. Its static
 * `@/components/ui/popover` import put Radix Popover and its positioning, focus and scroll-lock
 * stack in the first load of all 14 shell routes. After the #1370 dependency bump, main measured
 * `/[locale]/lists/[listId]` at 364.1 KiB against the 363 KiB ratchet, so every PR failed
 * `npm run check:bundle`. The bell's popover now loads with `import()` after hydration, and the
 * bell button with its unread count stays eager. MainContent imported the popover and never used it.
 * See docs/PERFORMANCE_BUDGETS.md, "Initial JavaScript".
 *
 * Checked as a grep for the same reason as list-route-dialog-is-not-first-load-adev-847: one
 * static import line puts the graph back.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8')

/**
 * `import ... from '<module>'` at the top level, not `import('<module>')`. An `import type`
 * line is erased at build time, so it does not count.
 */
function staticallyImports(source: string, specifier: string): boolean {
  const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // One statement only: a name list in braces may span lines, anything else stays on the line.
  return new RegExp(`^import\\s+(?!type\\s)(?:\\{[^}]*\\}|[^'"\\n{])*?from\\s+['"]${escaped}['"]`, 'm').test(source)
}

describe('ADEV-911: the closed notification bell does not load Radix Popover', () => {
  const files = [
    'components/notification-bell.tsx',
    'components/TaskManager/MainContent/MainContent.tsx',
  ]

  it.each(files)('%s does not statically import @/components/ui/popover', (file) => {
    expect(staticallyImports(read(file), '@/components/ui/popover')).toBe(false)
  })

  it('the bell loads its popover with import()', () => {
    const bell = read('components/notification-bell.tsx')
    expect(bell).toMatch(/import\(["']\.\/notification-bell-popover["']\)/)
    expect(staticallyImports(bell, './notification-bell-popover')).toBe(false)
  })
})
