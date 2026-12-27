/**
 * ADEV-424: "AI Agents" and "Connections" are one page, "Agents & Connections" at
 * /settings/agents-connections. Nothing user-facing may name the old pages or link
 * to their redirect stubs.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOT = join(__dirname, '..', '..')
const DIRS = ['app', 'lib', 'components']
// The redirect stubs themselves, and iOS's deep link (AITD-451).
const ALLOWED = [
  join('app', '[locale]', 'settings', 'connections'),
  join('app', '[locale]', 'settings', 'agents', 'page.tsx'),
  join('app', '[locale]', 'github-setup'),
  join('lib', 'astrid-agent', 'agent-copy.ts'),
  join('lib', 'astrid-agent', 'model-setup-prompt.ts'),
  join('lib', 'settings', 'agents-connections-redirect.ts'),
]
const STALE = [
  /Settings (→|>|->) (AI Agents|Connections)/,
  /['"`$}]\/settings\/connections\b/,
  /\/settings\/agents(?![-\w/])/,
]

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next') continue
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (/\.(ts|tsx)$/.test(name)) out.push(full)
  }
  return out
}

describe('stale Settings pointers (ADEV-424)', () => {
  it('names no retired settings page and links no redirect stub', () => {
    const offenders: string[] = []
    for (const d of DIRS) {
      for (const file of walk(join(ROOT, d))) {
        const rel = file.slice(ROOT.length + 1)
        if (ALLOWED.some(a => rel.startsWith(a))) continue
        const text = readFileSync(file, 'utf8')
        for (const re of STALE) if (re.test(text)) offenders.push(`${rel}: ${re}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
