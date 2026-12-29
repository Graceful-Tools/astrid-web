/**
 * ADEV-517: `deps:add` accepts an npm alias (`<alias>@npm:<package>@<version>`), and the gate judges
 * the real package behind it (Jon, 2026-12-29). An alias must never become a way to download
 * something Socket was not asked about.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { addedPackages, judge, lockfilePackages, purl, specProblem } from '@/scripts/lib/socket-package-gate.mjs'

const TS7 = 'https://registry.npmjs.org/typescript/-/typescript-7.1.2.tgz'
const clean = (name: string, version: string) => {
  const scoped = /^(@[^/]+)\/(.+)$/.exec(name)
  return { type: 'npm', ...(scoped ? { namespace: scoped[1], name: scoped[2] } : { name }), version, score: { supplyChain: 0.95 }, alerts: [] }
}
const locked = (packages: Record<string, unknown>) => lockfilePackages({ packages } as never)

describe('deps:add accepts aliases of registry packages (ADEV-517)', () => {
  it.each([
    '@typescript/native@npm:typescript@7.1.2',
    'typescript@npm:@typescript/typescript6@6.0.2',
    'ts7@npm:typescript@^7.1',
    'ts7@npm:typescript',
  ])('accepts %s', (spec) => {
    expect(specProblem(spec)).toBeNull()
  })

  it.each([
    'x@npm:',
    'x@npm:a@npm:b@1',
    'x@npm:a@github:b/c',
    'x@npm:a@https://example.com/x.tgz',
    'x@npm:a@file:../x',
    'x@npm:./local',
    'x@npm:https://example.com/x.tgz',
    'x@github:a/b',
    'x@file:../x',
    'x@workspace:*',
  ])('refuses %s', (spec) => {
    expect(specProblem(spec)).toMatch(/not a registry/)
  })
})

describe('the gate judges the package an alias really installs (ADEV-517)', () => {
  it('asks Socket about the real name, not the alias', () => {
    const [pkg] = locked({ 'node_modules/@typescript/native': { name: 'typescript', version: '7.1.2', resolved: TS7 } }).values()
    expect(purl(pkg)).toBe('pkg:npm/typescript@7.1.2')
    expect(judge([pkg], [clean('typescript', '7.1.2')])[0]).toEqual({ package: 'typescript@7.1.2', ok: true, reasons: [] })
  })

  it.each([
    ['another package', 'https://registry.npmjs.org/evil/-/evil-7.1.2.tgz'],
    ['another version', 'https://registry.npmjs.org/typescript/-/typescript-7.1.1.tgz'],
    ['another scope', 'https://registry.npmjs.org/@evil/typescript/-/typescript-7.1.2.tgz'],
    ['no download at all', undefined],
  ])('refuses an alias whose lockfile entry downloads %s', (_label, resolved) => {
    const [pkg] = locked({ 'node_modules/@typescript/native': { name: 'typescript', version: '7.1.2', resolved } }).values()
    const [judged] = judge([pkg], [clean('typescript', '7.1.2')])
    expect(judged.ok).toBe(false)
    expect(judged.reasons.join(' ')).toMatch(/download/)
  })

  it('refuses the same mismatch on a package installed under its own name', () => {
    const [pkg] = locked({ 'node_modules/thing': { version: '1.0.0', resolved: 'https://registry.npmjs.org/evil/-/evil-1.0.0.tgz' } }).values()
    expect(judge([pkg], [clean('thing', '1.0.0')])[0].ok).toBe(false)
  })

  it.each([
    ['another package', 'https://registry.npmjs.org/evil/-/evil-7.1.2.tgz'],
    ['an empty string', ''],
  ])('still sees a bad download (%s) when the base, or a second entry, has the same name and version', (_label, resolved) => {
    const good = { name: 'typescript', version: '7.1.2', resolved: TS7 }
    const bad = { ...good, resolved }
    const base = locked({ 'node_modules/typescript': good })
    for (const head of [
      locked({ 'node_modules/typescript': bad }),
      locked({ 'node_modules/a': bad, 'node_modules/typescript': good }),
      locked({ 'node_modules/typescript': good, 'node_modules/z': bad }),
    ]) {
      const added = addedPackages(base, head)
      expect(added).toHaveLength(1)
      expect(judge(added, [clean('typescript', '7.1.2')])[0].ok).toBe(false)
    }
  })
})

describe('the download rule fits the lockfiles in this repo (ADEV-517)', () => {
  const files = execFileSync('git', ['ls-files', '*package-lock.json'], { encoding: 'utf8' }).split('\n').filter(Boolean)

  it.each(files)('refuses nothing in %s for its download', (file) => {
    const packages = [...lockfilePackages(JSON.parse(readFileSync(file, 'utf8'))).values()]
    expect(packages.length).toBeGreaterThan(0)
    const refused = judge(packages, packages.map((pkg) => clean(pkg.name, pkg.version))).filter((judged) => !judged.ok)
    expect(refused).toEqual([])
  })
})
