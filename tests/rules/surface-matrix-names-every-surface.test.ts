/**
 * RULE — a new add field or centre surface is named in the surface matrix (ADEV-982).
 *
 * e2e/surface-matrix.spec.ts types into each add field of each centre surface on a desktop, an iPad
 * and a phone. The unit tests render one component alone, so none of them could see a second
 * surface drawing the same control, or a control missing from one: about a dozen of the bugs filed by
 * hand during the shared-patterns work were that. The spec walks `SURFACES` and
 * `COMPOSER_SURFACES` (e2e/utils/surface-matrix.ts), so this keeps those lists honest, in the way
 * every-e2e-spec-runs keeps the spec list honest.
 *
 * Add a `TaskComposer` `context={{ surface: "x" }}` and this fails until `x` is named in
 * COMPOSER_SURFACES with the matrix surfaces that draw it. Add a surface to SURFACES and the spec
 * runs it through every check; there is nothing else to wire.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { COMPOSER_SURFACES, SURFACES } from '@/e2e/utils/surface-matrix'

const ROOT = join(__dirname, '..', '..')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.tsx$/.test(name) ? [path] : []
  })
}

/** Every `context={{ surface: "..." }}` a component hands to TaskComposer. */
const composerSurfaces = [
  ...new Set(
    sourceFiles(join(ROOT, 'components')).flatMap(file =>
      [...readFileSync(file, 'utf8').split('\n').filter(line => !/^\s*(\*|\/\/)/.test(line)).join('\n').matchAll(/context=\{\{\s*surface:\s*["'](\w+)["']/g)].map(match => match[1]),
    ),
  ),
]

describe('the surface matrix names every add field (ADEV-982)', () => {
  it('finds the composer surfaces to check', () => {
    expect(composerSurfaces.length).toBeGreaterThan(2)
  })

  it('names every TaskComposer surface, and the matrix surfaces that draw it', () => {
    const unnamed = composerSurfaces.filter(surface => !COMPOSER_SURFACES[surface])
    expect(
      unnamed,
      'These add fields are in no e2e/utils/surface-matrix.ts COMPOSER_SURFACES entry. Add them, naming the SURFACES that draw each, so e2e/surface-matrix.spec.ts types into them',
    ).toEqual([])
  })

  it('keeps the list honest: no entry for a surface that is gone, or one the matrix does not run', () => {
    const gone = Object.keys(COMPOSER_SURFACES).filter(surface => !composerSurfaces.includes(surface))
    expect(gone, 'Remove these from COMPOSER_SURFACES').toEqual([])
    const unknown = Object.values(COMPOSER_SURFACES).flat().filter(surface => !SURFACES.includes(surface))
    expect(unknown, 'These are not in SURFACES').toEqual([])
  })

  it('has an add field for every matrix surface', () => {
    const drawn = new Set(Object.values(COMPOSER_SURFACES).flat())
    expect(SURFACES.filter(surface => !drawn.has(surface))).toEqual([])
  })
})
