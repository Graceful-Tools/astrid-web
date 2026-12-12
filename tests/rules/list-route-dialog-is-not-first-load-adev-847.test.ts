/**
 * RULE — the list route's first load does not carry Radix Dialog (ADEV-847).
 *
 * MainContent renders DescriptionDialog (the list's Agent Instructions) on every list page,
 * closed. Its static `@/components/ui/dialog` import put Radix Dialog and its scroll lock,
 * focus trap and aria-hidden stack (~11 KiB gzipped) in the first load of every TaskManager
 * route. On 2026-12-12 main measured `/[locale]/lists/[listId]` at 364.0 KiB on CI against
 * the 364 KiB ratchet, so ADEV-847's few added bytes failed `npm run check:bundle`. The
 * dialog body now loads through next/dynamic, the first time it opens, and is warmed after
 * hydration. See docs/PERFORMANCE_BUDGETS.md, "Initial JavaScript".
 *
 * Checked as a grep for the same reason as list-route-markdown-is-not-first-load: one
 * static import line puts the graph back.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const read = (file: string) => readFileSync(join(process.cwd(), file), 'utf8')

/** `import ... from '<module>'` at the top level, not `import('<module>')`. */
function staticallyImports(source: string, specifier: string): boolean {
  const escaped = specifier.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^import\\s[^;]*?from\\s+['"]${escaped}['"]`, 'm').test(source)
}

describe('ADEV-847: the closed description dialog does not load Radix Dialog', () => {
  const files = [
    'components/TaskManager/MainContent/DescriptionDialog.tsx',
    'components/TaskManager/MainContent/MainContent.tsx',
  ]

  it.each(files)('%s does not statically import @/components/ui/dialog', (file) => {
    expect(staticallyImports(read(file), '@/components/ui/dialog')).toBe(false)
  })

  it('DescriptionDialog loads its body through next/dynamic', () => {
    const dialog = read('components/TaskManager/MainContent/DescriptionDialog.tsx')
    expect(dialog).toMatch(/import\(["']\.\/DescriptionDialogBody["']\)/)
    expect(staticallyImports(dialog, './DescriptionDialogBody')).toBe(false)
  })
})
