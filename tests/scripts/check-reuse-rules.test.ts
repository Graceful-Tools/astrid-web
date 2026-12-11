/**
 * Task bc27c00a — prove each check:reuse rule FIRES.
 *
 * A green run over a clean repository proves nothing about a rule. This script
 * already shipped a rule whose pattern contained a double quote, which ended
 * the shell argument early so grep matched nothing and the rule reported a
 * confident zero (found in task d818849d). docs/WHITELABELING.md:288 makes the
 * same point: a gate that is green for the wrong reason is worse than none.
 *
 * So every rule is run against a fixture tree with the violation deliberately
 * planted, and separately against a clean tree, and must distinguish them.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { execTsxSync } from '../helpers/tsx-spawn'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let fixtureRoot: string
let cleanRoot: string

/** Files planted under the fixture root, keyed by the rule they must trip. */
const VIOLATIONS: Record<string, { path: string; content: string }> = {
  'inline-admin-check': {
    path: 'components/bad-admin.tsx',
    content: 'export const x = (list: any, u: any) => list.admins.some((a: any) => a.id === u.id)\n',
  },
  'inline-owner-check': {
    path: 'components/bad-owner.tsx',
    content: 'export const x = (list: any, u: any) => list.ownerId === u.id\n',
  },
  'hardcoded-add-task-copy': {
    path: 'components/bad-copy.tsx',
    content: 'export const x = <input placeholder="Add a task" />\n',
  },
  'hardcoded-brand-literal': {
    path: 'components/bad-brand.tsx',
    content: 'export const x = <p>Welcome to Astrid</p>\n',
  },
  // No extension at all: public/ is served as-is, so the scan cannot stop at *.ts (AWTD-1281).
  'public-brand-literal': {
    path: 'public/.well-known/apple-app-site-association',
    content: '{ "webcredentials": { "apps": ["34K3P7PD2W.Graceful-Tools-Inc.Astrid-App"] } }\n',
  },
  'hardcoded-jsx-copy': {
    path: 'components/bad-jsx.tsx',
    content: 'export const x = <p>Some visible copy</p>\n',
  },
  'hardcoded-hex-colour': {
    path: 'components/bad-hex.tsx',
    content: 'export const x = { color: "#3b82f6" }\n',
  },
  'hardcoded-identity': {
    path: 'lib/bad-identity.ts',
    content: "export const OWNER = 'someone@gmail.com'\n",
  },
  'direct-prisma-client': {
    path: 'lib/bad-prisma.ts',
    content: "import { PrismaClient } from '@prisma/client'\nexport const db = new PrismaClient()\n",
  },
}

function run(root: string): Record<string, string[]> {
  // Not a bare `npx`: that ENOENTs on Windows (ADEV-816, task ff990d64).
  const out = execTsxSync(
    [join(process.cwd(), 'scripts/check-reuse.ts'), '--json', '--root', root],
    { encoding: 'utf8', cwd: process.cwd() }
  )
  return JSON.parse(out).findings
}

beforeAll(() => {
  fixtureRoot = mkdtempSync(join(tmpdir(), 'reuse-dirty-'))
  cleanRoot = mkdtempSync(join(tmpdir(), 'reuse-clean-'))

  for (const root of [fixtureRoot, cleanRoot]) {
    for (const dir of ['components', 'app', 'hooks', 'lib', 'mcp', 'services', 'packages']) {
      mkdirSync(join(root, dir), { recursive: true })
    }
    // A file with nothing objectionable in it, so the clean run is not empty
    // for the trivial reason that grep had no files to read.
    writeFileSync(join(root, 'components/fine.tsx'), 'export const x = 1\n')
    // The service worker's storage keys are not copy: renaming them orphans every
    // installed client's offline cache, so they must not trip the public/ scan.
    mkdirSync(join(root, 'public'), { recursive: true })
    writeFileSync(
      join(root, 'public/sw.js'),
      "const CACHE_NAME = 'astrid-v1.0.8';\nconst db = new Dexie('AstridOfflineDB');\n"
    )
  }

  for (const { path, content } of Object.values(VIOLATIONS)) {
    mkdirSync(join(fixtureRoot, path.split('/').slice(0, -1).join('/')), { recursive: true })
    writeFileSync(join(fixtureRoot, path), content)
  }
  // A served dev helper page, the other shape AWTD-1281 found in public/.
  writeFileSync(join(fixtureRoot, 'public/icon-generator.html'), '<title>Astrid PWA Icon Generator</title>\n')
}, 120_000)

afterAll(() => {
  rmSync(fixtureRoot, { recursive: true, force: true })
  rmSync(cleanRoot, { recursive: true, force: true })
})

/*
 * Genuinely slow, not starved: this walks the repo running the reuse rules
 * and measures ~4.1s on an idle machine — against a 5s default. That is a
 * coin toss, and it is the one file here that needs its own budget rather
 * than the global headroom in vitest.config.ts.
 */
describe('check:reuse rules actually fire (task bc27c00a)', { timeout: 60_000 }, () => {
  it.each(Object.keys(VIOLATIONS))('%s catches its planted violation', (ruleId) => {
    const findings = run(fixtureRoot)

    expect(findings, `rule "${ruleId}" is not defined`).toHaveProperty(ruleId)
    expect(
      findings[ruleId].join('\n'),
      `rule "${ruleId}" did not flag ${VIOLATIONS[ruleId].path}`
    ).toContain(VIOLATIONS[ruleId].path.split('/').pop())
  }, 120_000)

  it('scans every served file type in public/, not just TypeScript (AWTD-1281)', () => {
    expect(run(fixtureRoot)['public-brand-literal'].join('\n')).toContain('icon-generator.html')
  }, 120_000)

  // AWTD-1495: an installed package's own dependencies (packages/*/node_modules,
  // gitignored) carried uuid's nil/max constants into hardcoded-identity and
  // turned predeploy red on any machine that had run npm install there.
  it('AWTD-1495: never scans node_modules, which git ignores', () => {
    const dep = join(fixtureRoot, 'packages/some-pkg/node_modules/uuid/dist')
    mkdirSync(dep, { recursive: true })
    writeFileSync(join(dep, 'nil.d.ts'), 'declare const _default: "00000000-0000-0000-0000-000000000000";\n')
    const findings = run(fixtureRoot)
    for (const hits of Object.values(findings)) {
      expect(hits.join('\n')).not.toContain('node_modules')
    }
  }, 120_000)

  // AWTD-1458: lib/brand/config.ts holds Astrid's defaults, each an env override, so its
  // feedbackListId is not a leak. Exempt by PATH: a config.ts anywhere else still trips.
  it('AWTD-1458: hardcoded-identity skips lib/brand/config.ts, not other config.ts files', () => {
    const uuid = "export const DEFAULTS = { feedbackListId: '6afe098f-e163-46f7-ac4b-4f879a9314eb' }\n"
    mkdirSync(join(fixtureRoot, 'lib/brand'), { recursive: true })
    mkdirSync(join(fixtureRoot, 'lib/i18n'), { recursive: true })
    writeFileSync(join(fixtureRoot, 'lib/brand/config.ts'), uuid)
    writeFileSync(join(fixtureRoot, 'lib/i18n/config.ts'), uuid)
    try {
      const hits = run(fixtureRoot)['hardcoded-identity'].join('\n')
      expect(hits).not.toContain('lib/brand/config.ts')
      expect(hits).toContain('lib/i18n/config.ts')
    } finally {
      rmSync(join(fixtureRoot, 'lib/brand'), { recursive: true, force: true })
      rmSync(join(fixtureRoot, 'lib/i18n'), { recursive: true, force: true })
    }
  }, 120_000)

  it('reports nothing on a clean tree', () => {
    const findings = run(cleanRoot)

    for (const [ruleId, hits] of Object.entries(findings)) {
      expect(hits, `rule "${ruleId}" false-positives on clean source`).toEqual([])
    }
  }, 120_000)
})
