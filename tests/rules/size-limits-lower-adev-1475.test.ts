/**
 * ADEV-1475: `npm run sizes:lower` lowers a file's size limit when the file shrank,
 * and never raises one. The limits themselves are held by oversized-files-ratchet.test.ts.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { lowerSizeLimits, sizeLimits, SIZE_LIMITS_FILE } from '@/scripts/lib/size-limits'

const SOURCE = `const THRESHOLD = 800
const BUDGETS: Record<string, number> = {
  // 950 → 900: why it shrank last time.
  'lib/a.ts': 900,
  'lib/b.ts': 1200, // kept
}
const OTHER = {
  'lib/a.ts': 900,
}
`
const sizes = (a: number, b: number) => (file: string) => ({ 'lib/a.ts': a, 'lib/b.ts': b })[file] ?? null

describe('lowering size limits (ADEV-1475)', () => {
  it('lowers the limit of a file that shrank and touches nothing else', () => {
    const result = lowerSizeLimits(SOURCE, sizes(850, 1200))
    expect(result.lowered).toEqual([{ file: 'lib/a.ts', limit: 900, actual: 850 }])
    expect(result.source).toBe(SOURCE.replace("'lib/a.ts': 900", "'lib/a.ts': 850"))
  })

  it('refuses to raise a limit, and still lowers the others', () => {
    const result = lowerSizeLimits(SOURCE, sizes(901, 1100))
    expect(result.over).toEqual([{ file: 'lib/a.ts', limit: 900, actual: 901 }])
    expect(result.source).toBe(SOURCE.replace('1200', '1100'))
  })

  it('changes nothing when nothing shrank', () => {
    const result = lowerSizeLimits(SOURCE, sizes(900, 1200))
    expect(result).toEqual({ source: SOURCE, lowered: [], over: [], missing: [] })
  })

  it('reports a file that is gone and keeps its limit', () => {
    const result = lowerSizeLimits(SOURCE, file => (file === 'lib/a.ts' ? 900 : null))
    expect(result.missing).toEqual(['lib/b.ts'])
    expect(result.source).toBe(SOURCE)
  })

  it('refuses a list it cannot read', () => {
    expect(() => lowerSizeLimits('const X = 1', () => 1)).toThrow(/BUDGETS/)
    expect(() => sizeLimits("const BUDGETS = {\n  'lib/a.ts': LIMIT,\n}\n")).toThrow(/LIMIT/)
  })

  it('reads every limit in the real list', () => {
    const limits = sizeLimits(readFileSync(SIZE_LIMITS_FILE, 'utf8'))
    expect(limits.map(limit => limit.file)).toContain('services/task.service.ts')
    expect(new Set(limits.map(limit => limit.file)).size).toBe(limits.length)
  })
})
