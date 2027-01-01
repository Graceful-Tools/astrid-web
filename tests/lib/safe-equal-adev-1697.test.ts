/** ADEV-1697: a secret that arrives in a request is compared in constant time, by one helper. */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { safeEqual } from '@/lib/safe-equal'

describe('safeEqual (ADEV-1697)', () => {
  it('matches only the same text', () => {
    expect(safeEqual('secret', 'secret')).toBe(true)
    expect(safeEqual('secreT', 'secret')).toBe(false)
  })

  it('answers no, rather than throwing, for a missing value or another length', () => {
    expect(safeEqual(null, 'secret')).toBe(false)
    expect(safeEqual(undefined, 'secret')).toBe(false)
    expect(safeEqual('', 'secret')).toBe(false)
    expect(safeEqual('secret-and-more', 'secret')).toBe(false)
    // One character each, but not the same number of bytes.
    expect(safeEqual('é', 'e')).toBe(false)
  })

  it('ADEV-1697: no server code compares a shared secret with === or !==', () => {
    const plain = /[!=]== *(expected(Secret)?\b(?!\.)|secret\b|`Bearer \$\{)/
    const found = ['app/api', 'lib'].flatMap(dir =>
      readdirSync(join(process.cwd(), dir), { recursive: true, encoding: 'utf8' })
        .filter(name => name.endsWith('.ts'))
        .filter(name =>
          readFileSync(join(process.cwd(), dir, name), 'utf8')
            .split('\n')
            .some(line => !/^\s*(\*|\/\/)/.test(line) && plain.test(line)),
        )
        .map(name => `${dir}/${name}`),
    )
    expect(found).toEqual([])
  })
})
