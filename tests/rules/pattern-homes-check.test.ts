/**
 * ADEV-949: the pattern-home and core-rule-shadow checks.
 *
 * A check that has never been seen to fail proves nothing, so each rule gets a
 * fixture that must fail and one that must pass, and the real register must be
 * green on the real tree.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { checkPatternHomes, importedModules, type PatternHomesRegister, type SourceFile } from '@/scripts/lib/pattern-homes'

const register: PatternHomesRegister = {
  version: 1,
  patterns: [
    {
      id: 'picker',
      description: 'the picker',
      internals: ['components/picker'],
      home: ['components/detail.tsx', 'components/detail/'],
      allowed: ['components/legacy.tsx'],
    },
  ],
  coreRuleShadows: { description: 'x', budget: 1, files: ['lib/old-rules.ts'] },
  staleResponses: { description: 'x', home: 'hooks/useAsyncData.ts', allowed: [] },
  listProjectParity: { description: 'x', roots: [], owedBudget: 0, files: [] },
}
const file = (path: string, source: string): SourceFile => ({ path, source })
const run = (files: SourceFile[], reg = register) => checkPatternHomes(reg, files, () => true)
const legacy = file('components/legacy.tsx', "import { Picker } from '@/components/picker'")
const shadow = file('lib/old-rules.ts', '/** Canonical in astrid-core (crates/astrid-rules/src/x.rs). */\nexport const x = 1')

describe('single-home imports (ADEV-949)', () => {
  it('fails a new file outside the home that imports the internals', () => {
    const problems = run([legacy, shadow, file('components/new-thing.tsx', "import { Picker } from './picker'")])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('components/new-thing.tsx')
  })

  it('passes the home, and the budgeted importer', () => {
    expect(run([legacy, shadow, file('components/detail/row.tsx', "import { Picker } from '@/components/picker'")])).toEqual([])
  })

  it('does not count a comment, or a package of the same name', () => {
    expect(importedModules(file('components/a.tsx', "// import x from '@/components/picker'\nimport y from 'picker'"))).toEqual([])
  })

  it('fails when a budgeted importer stopped importing: the budget only goes down', () => {
    const problems = run([file('components/legacy.tsx', 'export {}'), shadow])
    expect(problems.join('\n')).toContain('Remove it from "allowed"')
  })
})

describe('core-rule shadows (ADEV-949)', () => {
  it('fails a new lib file that names a core rule and never calls lib/core-rules/', () => {
    const problems = run([legacy, shadow, file('lib/new-rules.ts', '/**\n * Mirror of crates/astrid-rules/src/y.rs\n */\nexport const y = 2')])
    expect(problems).toHaveLength(1)
    expect(problems[0]).toContain('lib/new-rules.ts')
  })

  it('passes a new file that names the rule and asks the core', () => {
    const adapter = file('lib/adapter.ts', "/** Canonical in astrid-core. */\nimport { ask } from '@/lib/core-rules/waiting-core'\nexport { ask }")
    expect(run([legacy, shadow, adapter])).toEqual([])
  })

  it('fails when the count rises past the budget', () => {
    const problems = run([legacy], { ...register, coreRuleShadows: { description: 'x', budget: 1, files: ['lib/a.ts', 'lib/b.ts'] } })
    expect(problems.join('\n')).toContain('The count never rises')
  })

  it('fails when the count fell but the budget did not', () => {
    const problems = run([legacy], { ...register, coreRuleShadows: { description: 'x', budget: 2, files: ['lib/a.ts'] } })
    expect(problems.join('\n')).toContain('Lower "budget"')
  })
})

describe('surface lists (ADEV-983)', () => {
  const mounted: PatternHomesRegister = {
    ...register,
    patterns: [{ ...register.patterns[0], mounts: { entry: ['components/composer'], surfaces: ['components/list.tsx'] } }],
  }
  const list = file('components/list.tsx', "import { C } from './composer'")
  const doc = 'List: components/list.tsx'

  it('fails a component that gains a mount the table does not name', () => {
    const problems = run([legacy, shadow, list, file('components/new-header.tsx', "import { C } from '@/components/composer'")], mounted)
    expect(problems.some((p) => p.includes('components/new-header.tsx') && p.includes('surface table'))).toBe(true)
  })

  it('fails a surface that stopped mounting, and one the doc does not name', () => {
    expect(run([legacy, shadow, file('components/list.tsx', 'export {}')], mounted).join('\n')).toContain('no longer mounts')
    expect(checkPatternHomes(mounted, [legacy, shadow, list], () => true, 'nothing here').join('\n')).toContain('does not name it')
  })

  it('passes when every mount is named', () => {
    expect(checkPatternHomes(mounted, [legacy, shadow, list], () => true, doc)).toEqual([])
  })
})

describe('the real register', () => {
  it('is green on this tree', () => {
    const files: SourceFile[] = []
    const walk = (dir: string) => {
      for (const entry of readdirSync(join(process.cwd(), dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`
        if (entry.isDirectory()) {
          if (entry.name !== 'node_modules') walk(rel)
        } else if (/\.tsx?$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)) {
          files.push({ path: rel, source: readFileSync(join(process.cwd(), rel), 'utf8') })
        }
      }
    }
    for (const dir of ['components', 'hooks', 'app', 'lib', 'contexts', 'mcp', 'services', 'packages', 'pages']) {
      if (existsSync(join(process.cwd(), dir))) walk(dir)
    }
    const real = JSON.parse(readFileSync(join(process.cwd(), 'tests/rules/pattern-homes.json'), 'utf8')) as PatternHomesRegister
    const doc = readFileSync(join(process.cwd(), 'docs/specs/SHARED_PATTERNS.md'), 'utf8')
    expect(checkPatternHomes(real, files, (p) => existsSync(join(process.cwd(), p)), doc)).toEqual([])
  })
})
