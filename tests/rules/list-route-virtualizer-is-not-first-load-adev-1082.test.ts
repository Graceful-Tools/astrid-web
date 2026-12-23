/**
 * RULE — the list route's first load does not carry @tanstack/react-virtual (ADEV-1082).
 *
 * VirtualizedTaskList draws only past the virtualize threshold (150 tasks), yet MainContent
 * imported it statically, so the windowing library sat in the first load of every TaskManager
 * route. The board column already loaded it on demand (ADEV-156). On 2026-12-22 the
 * react-virtual 3.14.34 -> 3.15.4 bump (#1439, +1.2 KiB gzipped: its iOS touch-gesture
 * handling) took `/[locale]/lists/[listId]` to 340.2 KiB on CI against the 339 KiB ratchet,
 * and every PR failed `npm run check:bundle`. Both surfaces now use the one
 * `LazyVirtualizedTaskList` in lazy-panels.
 *
 * Checked as a grep for the same reason as list-route-dialog-is-not-first-load-adev-847: one
 * static import line puts the graph back.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8')

/** `import ... from '<module>'` at the top level, not `import('<module>')`. */
function staticallyImports(source: string, specifier: RegExp): boolean {
  return new RegExp(`^import\\s[^;]*?from\\s+['"]${specifier.source}['"]`, 'm').test(source)
}

const VIRTUALIZED_LIST = /(?:\.\/|@\/components\/TaskManager\/MainContent\/)VirtualizedTaskList/

describe('ADEV-1082: the windowed task list loads on demand', () => {
  const surfaces = ['components/TaskManager/MainContent/MainContent.tsx', 'components/board-column.tsx']

  it.each(surfaces)('%s does not statically import VirtualizedTaskList', (file) => {
    expect(staticallyImports(read(file), VIRTUALIZED_LIST)).toBe(false)
  })

  it.each(surfaces)('%s draws the shared LazyVirtualizedTaskList', (file) => {
    expect(read(file)).toMatch(/LazyVirtualizedTaskList/)
  })

  it('lazy-panels loads VirtualizedTaskList through next/dynamic', () => {
    const panels = read('components/TaskManager/lazy-panels.tsx')
    expect(panels).toMatch(/import\(["']\.\/MainContent\/VirtualizedTaskList["']\)/)
    expect(staticallyImports(panels, VIRTUALIZED_LIST)).toBe(false)
  })
})
