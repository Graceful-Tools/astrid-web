// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

/**
 * ADEV-517: two TypeScripts are installed on purpose. `tsc` is 7 (about 5x faster), and
 * `import 'typescript'` stays the 6 API, which ESLint and Next need until typescript-eslint accepts 7.
 *
 * `@typescript/typescript6` brings its own TypeScript 6, which also ships a `tsc`. If an install ever
 * linked that one, every type-check would still pass, on the old compiler, and nothing would say so.
 */
const bin = (name: string) => path.join(process.cwd(), 'node_modules/.bin', name)

describe('TypeScript 7 beside 6 (ADEV-517)', () => {
  it('runs TypeScript 7.1 as `tsc`', () => {
    expect(realpathSync(bin('tsc'))).toContain(path.join('node_modules', '@typescript', 'native'))
    expect(execFileSync(process.execPath, [bin('tsc'), '--version'], { encoding: 'utf8' })).toMatch(/^Version 7\.1\./)
  })

  it('keeps the 6 compiler API for `typescript`', () => {
    expect(ts.version).toMatch(/^6\./)
    expect(typeof ts.createProgram).toBe('function')
  })
})
