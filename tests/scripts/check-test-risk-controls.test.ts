// @vitest-environment node
// ADEV-290: check:risk-controls must flag a plain vitest it.skip('title', fn).
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'

const repo = path.resolve(__dirname, '../..')
// Outside tests/: other suites walk that tree, and a fixture appearing or vanishing mid-walk
// failed them (ADEV-311). The script scans this folder through RISK_CONTROLS_EXTRA_TEST_DIR.
const dir = mkdtempSync(path.join(tmpdir(), 'risk-controls-'))

function run(body: string, name = 'fixture.test.ts') {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, name), body)
  try {
    execFileSync('npx', ['tsx', 'scripts/check-test-risk-controls.ts'], {
      cwd: repo,
      encoding: 'utf8',
      stdio: 'pipe',
      env: { ...process.env, RISK_CONTROLS_EXTRA_TEST_DIR: dir },
    })
    return ''
  } catch (e) {
    const err = e as { stderr?: string; stdout?: string }
    return `${err.stderr ?? ''}${err.stdout ?? ''}`
  }
}

describe('check-test-risk-controls skip classification (ADEV-290)', () => {
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('flags it.skip with a title string', () => {
    expect(run(`it.skip('title', () => {})\n`)).toContain('fixture.test.ts:1')
  })

  it('flags describe.skip', () => {
    expect(run(`describe.skip('x', () => {})\n`)).toContain('fixture.test.ts:1')
  })

  it('allows a conditional test.skip(condition, reason)', () => {
    expect(run(`test.skip(browserName !== 'chromium', 'reason')\n`)).not.toContain('fixture.test.ts')
  })

  it('flags an it.todo that names no task, allows one that does', () => {
    expect(run(`it.todo('someday')\n`)).toContain('fixture.test.ts:1')
    expect(run(`it.todo('AWTD-1554 follow-up')\n`)).not.toContain('fixture.test.ts')
  })

  it('allows describe.skip inside a ternary', () => {
    expect(run(`(cond ? describe : describe.skip)('x', () => {})\n`)).not.toContain('fixture.test.ts')
  })

  it('flags test.skip(true, reason): an always-true condition is not a condition', () => {
    expect(run(`test.skip(true, 'reason')\n`)).toContain('fixture.test.ts:1')
  })

  it('flags it.skip with a template-literal title', () => {
    expect(run('it.skip(`title`, () => {})\n')).toContain('fixture.test.ts:1')
  })

  it('reads .tsx test files, JSX included, and reports the line', () => {
    const out = run(`const el = <div />\n\nit.skip('x', () => el)\n`, 'fixture.test.tsx')
    rmSync(path.join(dir, 'fixture.test.tsx'), { force: true })
    expect(out).toContain('fixture.test.tsx:3')
  })
})

// AWTD-1397: TypeScript 7's package no longer exports the classic compiler API (createSourceFile,
// forEachChild) from its main entry, so this gate must run with `typescript` unavailable.
describe('check-test-risk-controls runs without the TypeScript compiler API (AWTD-1397)', () => {
  it('passes on this repo with any import of typescript refused', () => {
    // Outside tests/, where other suites walk the tree.
    const hookDir = mkdtempSync(path.join(tmpdir(), 'awtd-1397-'))
    const hooks = path.join(hookDir, 'refuse-typescript.mjs')
    writeFileSync(
      hooks,
      [
        "export async function resolve(specifier, context, next) {",
        "  if (specifier === 'typescript' || specifier.startsWith('typescript/')) throw new Error('typescript refused (AWTD-1397)')",
        '  return next(specifier, context)',
        '}',
      ].join('\n'),
    )
    const register = path.join(hookDir, 'register.mjs')
    writeFileSync(
      register,
      [
        "import Module, { register } from 'node:module'",
        `register(${JSON.stringify(pathToFileURL(hooks).href)})`,
        // tsx loads the script as CommonJS, so refuse the require path too.
        'const resolve = Module._resolveFilename',
        "Module._resolveFilename = function (request, ...rest) {",
        "  if (request === 'typescript' || request.startsWith('typescript/')) throw new Error('typescript refused (AWTD-1397)')",
        '  return resolve.call(this, request, ...rest)',
        '}',
      ].join('\n'),
    )
    const out = execFileSync('npx', ['tsx', '--import', pathToFileURL(register).href, 'scripts/check-test-risk-controls.ts'], {
      cwd: repo,
      encoding: 'utf8',
      stdio: 'pipe',
    })
    rmSync(hookDir, { recursive: true, force: true })
    expect(out).toContain('no indefinite skips')
  })
})
