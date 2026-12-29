/**
 * The logic behind `npm run sizes:lower` (ADEV-1475).
 *
 * The limits live in tests/rules/oversized-files-ratchet.test.ts, beside the
 * history of each file, so they are rewritten in place: a number changes, the
 * comments stay. A limit is never raised here. Raising one is a hand edit with
 * its reason in the commit message.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const SIZE_LIMITS_FILE = 'tests/rules/oversized-files-ratchet.test.ts'

const BLOCK = /^const BUDGETS\b[^\n]*\{\n([\s\S]*?)^\}/m
const ENTRY = /^(\s*'([^']+)':\s*)(\d+)(,?\s*(?:\/\/.*)?)$/

export interface SizeLimit {
  file: string
  limit: number
}

export interface MeasuredLimit extends SizeLimit {
  actual: number
}

export interface LoweredLimits {
  source: string
  lowered: MeasuredLimit[]
  /** Over their limit: refused, the limit is left as it was. */
  over: MeasuredLimit[]
  missing: string[]
}

export function lineCount(root: string, file: string): number {
  return readFileSync(join(root, file), 'utf8').split('\n').length - 1
}

export function measureFile(root: string): (file: string) => number | null {
  return file => (existsSync(join(root, file)) ? lineCount(root, file) : null)
}

/** Rewrites each limit in the list. A line that is neither a limit, a comment nor blank is an error, never skipped. */
function mapLimits(source: string, next: (limit: SizeLimit) => number): string {
  const block = BLOCK.exec(source)
  if (!block) throw new Error(`No BUDGETS list found in ${SIZE_LIMITS_FILE}.`)
  const start = block.index + block[0].indexOf('\n') + 1
  const body = block[1]
    .split('\n')
    .map(line => {
      if (/^\s*(\/\/.*)?$/.test(line)) return line
      const entry = ENTRY.exec(line)
      if (!entry) throw new Error(`Cannot read this line of the BUDGETS list: ${line.trim()}`)
      return `${entry[1]}${next({ file: entry[2], limit: Number(entry[3]) })}${entry[4]}`
    })
    .join('\n')
  return source.slice(0, start) + body + source.slice(start + block[1].length)
}

export function sizeLimits(source: string): SizeLimit[] {
  const limits: SizeLimit[] = []
  mapLimits(source, limit => {
    limits.push(limit)
    return limit.limit
  })
  return limits
}

export function lowerSizeLimits(source: string, measure: (file: string) => number | null): LoweredLimits {
  const lowered: MeasuredLimit[] = []
  const over: MeasuredLimit[] = []
  const missing: string[] = []
  const next = mapLimits(source, ({ file, limit }) => {
    const actual = measure(file)
    if (actual === null) missing.push(file)
    else if (actual > limit) over.push({ file, limit, actual })
    else if (actual < limit) {
      lowered.push({ file, limit, actual })
      return actual
    }
    return limit
  })
  return { source: next, lowered, over, missing }
}
