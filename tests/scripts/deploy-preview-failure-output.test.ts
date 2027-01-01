/**
 * RED for task 800e00fc.
 *
 * `deploy-preview.sh --production` printed one line, exited 1, and said nothing
 * about why. Nothing had deployed, and the only way to discover that was to ask
 * the Vercel API what production was serving.
 *
 * Two faults combined. The deploy output goes into a variable that is never
 * printed on the production path, and `set -e` aborts the script the moment the
 * command substitution fails — before even the empty-URL case is reached. The
 * preview path has an empty-URL guard; production never got one.
 *
 * docs/CLI_OPERATIONS.md §0 warns four times over about believing something
 * shipped when it did not. A deploy tool that fails silently is the strongest
 * version of that failure, so these tests drive the script with a stubbed
 * `vercel` on PATH rather than asserting on its source.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

const SCRIPT = path.resolve(__dirname, '../../scripts/deploy-preview.sh')

let binDir: string

function stubVercel(body: string) {
  const npx = path.join(binDir, 'npx')
  fs.writeFileSync(npx, `#!/usr/bin/env bash\n${body}\n`)
  fs.chmodSync(npx, 0o755)
}

function runProduction(options: { cwd?: string } = {}): { status: number; output: string } {
  try {
    const stdout = execFileSync('bash', [SCRIPT, '--production'], {
      encoding: 'utf8',
      cwd: options.cwd,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        VERCEL_TOKEN: 'test-token',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, output: stdout }
  } catch (error) {
    const e = error as { status: number; stdout?: string; stderr?: string }
    return { status: e.status ?? 1, output: `${e.stdout ?? ''}${e.stderr ?? ''}` }
  }
}

/**
 * A git repo sitting on a detached HEAD — `git branch --show-current` prints
 * nothing there. That is what a GitHub Actions checkout looks like, and it is
 * also what you get by following docs/CLI_OPERATIONS.md §0's own instruction to
 * "check out the commit you mean to ship".
 */
function detachedHeadRepo(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'detached-head-'))
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  git('init', '-q')
  git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'root')
  git('checkout', '-q', '--detach', 'HEAD')
  return dir
}

beforeEach(() => {
  binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-stub-'))
})

afterEach(() => {
  fs.rmSync(binDir, { recursive: true, force: true })
})

describe('deploy-preview.sh --production', () => {
  it('fails loudly, showing the error, when the deploy command fails', () => {
    stubVercel('echo "Error: You do not have permission" >&2; exit 1')

    const { status, output } = runProduction()

    expect(status).not.toBe(0)
    expect(output).toContain('You do not have permission')
  })

  it('fails when the deploy exits zero but produced no deployment URL', () => {
    // A silent success with no URL means nothing shipped.
    stubVercel('echo "nothing useful here"; exit 0')

    const { status, output } = runProduction()

    expect(status).not.toBe(0)
    expect(output).toContain('nothing useful here')
  })

  it('redacts the Vercel token from error output', () => {
    // Vercel's own failure payload echoes a retry command containing
    // --token=<secret>, so printing deploy output would leak it into a
    // terminal, a CI log, or a pasted bug report.
    stubVercel('echo "retry: vercel deploy --token=sup3rs3cr3ttoken --scope x" >&2; exit 1')

    const { status, output } = runProduction()

    expect(status).not.toBe(0)
    expect(output).not.toContain('sup3rs3cr3ttoken')
    expect(output).toContain('REDACTED')
  })

  it('deploys from a detached HEAD, where there is no current branch', () => {
    // Production goes to astrid.cc regardless of branch, and the script never
    // reads BRANCH on this path — but it demanded one anyway and died with
    // "Could not determine branch" before reaching the deploy.
    //
    // That made every one of these tests fail on GitHub Actions (which checks
    // out a detached HEAD), which is why the authenticated-critical and
    // Build & Test PR jobs were red while the same tests passed locally on a
    // branch. It also blocked the documented way to ship a specific commit.
    const repo = detachedHeadRepo()
    try {
      stubVercel('echo "https://astrid-abc123-gracefultools.vercel.app"; exit 0')

      const { status, output } = runProduction({ cwd: repo })

      expect(output).not.toContain('Could not determine branch')
      expect(status).toBe(0)
      expect(output).toContain('https://astrid-abc123-gracefultools.vercel.app')
    } finally {
      fs.rmSync(repo, { recursive: true, force: true })
    }
  })

  it('reports the deployment URL on success', () => {
    stubVercel('echo "https://astrid-abc123-gracefultools.vercel.app"; exit 0')

    const { status, output } = runProduction()

    expect(status).toBe(0)
    expect(output).toContain('https://astrid-abc123-gracefultools.vercel.app')
  })

  it('says it ships code only, so nobody expects it to migrate (ADEV-1661)', () => {
    stubVercel('echo "https://astrid-abc123-gracefultools.vercel.app"; exit 0')

    expect(runProduction().output).toMatch(/code only/i)
  })
})

/**
 * AWTD-1373: previews deploy with a token scoped to the astrid-web-preview
 * project, and the `*.astrid.cc` wildcard stays on the production project. So
 * the `<branch>.astrid.cc` alias can be refused while the deploy itself
 * succeeded. Under `set -e` that refusal failed the run and hid a working
 * preview.
 */
describe('deploy-preview.sh (preview) when the alias is refused (AWTD-1373)', () => {
  function namedBranchRepo(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'named-branch-'))
    const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
    git('init', '-q', '-b', 'fix/some-thing')
    git('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'root')
    return dir
  }

  it('still succeeds and reports the vercel.app URL', () => {
    stubVercel(`if [ "$2" = "alias" ]; then echo "Error: You don't have access to the domain" >&2; exit 1; fi
echo "Preview: https://astrid-web-preview-abc123.vercel.app"`)
    const cwd = namedBranchRepo()
    let status = 0
    let output = ''
    try {
      output = execFileSync('bash', [SCRIPT], {
        encoding: 'utf8',
        cwd,
        env: { ...process.env, PATH: `${binDir}:${process.env.PATH}`, VERCEL_TOKEN: 'test-token' },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (error) {
      const e = error as { status: number; stdout?: string; stderr?: string }
      status = e.status ?? 1
      output = `${e.stdout ?? ''}${e.stderr ?? ''}`
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
    expect(status, output).toBe(0)
    expect(output).toContain('https://astrid-web-preview-abc123.vercel.app')
    expect(output).toMatch(/could not alias some-thing\./i)
    expect(output).not.toContain('Live at: https://some-thing.')
  })
})
