import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// ADEV-981: Tailwind 4 removed these utilities, so a class that uses one is a silent no-op
// (`bg-black bg-opacity-50` paints opaque black). Use `bg-black/50`, `shrink-0`, `grow`,
// `text-ellipsis` and `box-decoration-slice` instead.
const REMOVED = /(?<![\w-])(?:(?:bg|text|border|divide|ring|placeholder)-opacity-|flex-shrink(?:-|(?![\w:-]))|flex-grow(?:-|(?![\w:-]))|overflow-ellipsis|decoration-slice|decoration-clone)/

const ROOTS = ['app', 'components', 'lib', 'hooks']

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) walk(path, out)
    else if (/\.(tsx?|css|mdx)$/.test(name)) out.push(path)
  }
  return out
}

describe('ADEV-981: no utility Tailwind 4 removed', () => {
  it('the pattern catches each removed utility', () => {
    for (const cls of [
      'bg-opacity-50', 'hover:bg-opacity-20', 'text-opacity-80', 'border-opacity-10',
      'flex-shrink-0', 'flex-shrink', 'flex-grow', 'flex-grow-0', 'overflow-ellipsis',
      'decoration-slice',
    ]) {
      expect(REMOVED.test(`className="x ${cls} y"`), cls).toBe(true)
    }
    for (const cls of ['bg-black/50', 'shrink-0', 'grow', 'text-ellipsis', 'box-decoration-slice']) {
      expect(REMOVED.test(`className="x ${cls} y"`), cls).toBe(false)
    }
  })

  it('no source file uses one', () => {
    const offenders: string[] = []
    for (const root of ROOTS) {
      for (const file of walk(root)) {
        readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
          if (REMOVED.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`)
        })
      }
    }
    expect(offenders).toEqual([])
  })
})
