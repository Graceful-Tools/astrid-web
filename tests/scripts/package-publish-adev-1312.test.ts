/**
 * ADEV-1312: the ship bot merges with GITHUB_TOKEN, and GitHub starts no push workflow for that
 * token, so #1582 landed astrid-sdk 1.1.0 on main and npm stayed at 1.0.8.
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'
import { PUBLISHED_PACKAGES, startPackagePublishes } from '@/scripts/lib/package-publish'

const [sdk, channel] = PUBLISHED_PACKAGES

describe('ADEV-1312: the ship bot starts the publish workflows its merges cannot', () => {
  let repo: string
  let npm: Record<string, { versions: string[]; latest: string } | Error>
  let runs: Array<{ status: string; headSha: string }>
  let dispatched: string[][]
  let lines: string[]

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' })
  const head = () => git('rev-parse', 'HEAD').trim()

  /** Commit on main; `origin/main` follows, as it does after the tick's fetch. */
  function commit(message: string, files: Record<string, string>) {
    for (const [path, body] of Object.entries(files)) {
      mkdirSync(join(repo, path, '..'), { recursive: true })
      writeFileSync(join(repo, path), body)
    }
    git('add', '-A')
    git('commit', '-qm', message)
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  }
  const version = (dir: string, v: string) => ({ [`${dir}/package.json`]: JSON.stringify({ version: v }) })

  const run = (command: string, args: string[]): string => {
    if (command === 'git') return git(...args)
    if (command === 'npm') {
      const answer = npm[args[1]]
      if (answer instanceof Error) throw answer
      return JSON.stringify({ versions: answer.versions, 'dist-tags': { latest: answer.latest } })
    }
    if (args[0] === 'run') return JSON.stringify(runs)
    dispatched.push(args)
    return ''
  }
  const tick = (dryRun = false) =>
    startPackagePublishes({ run, log: line => lines.push(line), sha: head(), dryRun })

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'adev-1312-'))
    git('init', '-q', '-b', 'main')
    git('config', 'user.email', 'test@example.com')
    git('config', 'user.name', 'test')
    git('config', 'commit.gpgsign', 'false')
    commit('released', {
      ...version(sdk.dir, '1.0.8'), ...version(channel.dir, '2.2.0'),
      [`${sdk.dir}/src/index.ts`]: 'one', [`${channel.dir}/src/index.ts`]: 'one',
    })
    git('tag', 'astrid-sdk-v1.0.8')
    git('tag', 'openclaw-astrid-channel-v2.2.0')
    npm = {
      [sdk.name]: { versions: ['1.0.7', '1.0.8'], latest: '1.0.8' },
      [channel.name]: { versions: ['2.2.0'], latest: '2.2.0' },
    }
    runs = []
    dispatched = []
    lines = []
  })
  afterEach(() => rmSync(repo, { recursive: true, force: true }))

  it('publishes a version npm does not have exactly as written', () => {
    commit('chat 1.1', { ...version(sdk.dir, '1.1.0'), [`${sdk.dir}/src/index.ts`]: 'two' })
    expect(tick()).toEqual([`${sdk.name} 1.1.0`])
    expect(dispatched).toEqual([
      ['workflow', 'run', 'publish-astrid-sdk.yml', '--ref', 'main', '-f', 'version_bump=none'],
    ])
  })

  it('asks for a patch when the source moved and npm already has the version', () => {
    commit('a fix', { [`${sdk.dir}/src/index.ts`]: 'two' })
    tick()
    expect(dispatched).toEqual([
      ['workflow', 'run', 'publish-astrid-sdk.yml', '--ref', 'main', '-f', 'version_bump=patch'],
    ])
  })

  it('sees source that arrived in a merge commit', () => {
    git('checkout', '-qb', 'agent/x')
    writeFileSync(join(repo, sdk.dir, 'src/index.ts'), 'two')
    git('commit', '-qam', 'a fix')
    git('checkout', '-q', 'main')
    git('merge', '-q', '--no-ff', '-m', 'Merge pull request #1', 'agent/x')
    git('update-ref', 'refs/remotes/origin/main', 'HEAD')
    tick()
    expect(dispatched).toHaveLength(1)
  })

  it('starts the channel workflow for a new version, with no input it does not take', () => {
    commit('channel 2.3', version(channel.dir, '2.3.0'))
    tick()
    expect(dispatched).toEqual([['workflow', 'run', 'publish-openclaw-astrid-channel.yml', '--ref', 'main']])
  })

  it('never bumps the channel: its version is raised in the PR', () => {
    commit('channel docs', { [`${channel.dir}/README.md`]: 'words' })
    expect(tick()).toEqual([])
    expect(dispatched).toEqual([])
  })

  it('starts nothing when nothing is unpublished, or the change says [skip-publish]', () => {
    commit('elsewhere', { 'README.md': 'words' })
    commit('comments only [skip-publish]', { [`${sdk.dir}/src/index.ts`]: 'two' })
    expect(tick()).toEqual([])
    expect(dispatched).toEqual([])
  })

  it('does not start a second run while one is going, or after one ran for this commit', () => {
    commit('a fix', { [`${sdk.dir}/src/index.ts`]: 'two' })
    runs = [{ status: 'in_progress', headSha: 'f'.repeat(40) }]
    tick()
    runs = [{ status: 'completed', headSha: head() }]
    tick()
    expect(dispatched).toEqual([])
    runs = [{ status: 'completed', headSha: 'f'.repeat(40) }]
    tick()
    expect(dispatched).toHaveLength(1)
  })

  it('waits for the version bump PR, since patching again would repeat a published version', () => {
    commit('a fix', { [`${sdk.dir}/src/index.ts`]: 'two' })
    git('tag', 'astrid-sdk-v1.0.9')
    npm[sdk.name] = { versions: ['1.0.8', '1.0.9'], latest: '1.0.9' }
    commit('another fix', { [`${sdk.dir}/src/index.ts`]: 'three' })
    expect(tick()).toEqual([])
    expect(lines.join('\n')).toContain('1.0.9')
  })

  it('an npm failure is not "unpublished", and does not stop the other package', () => {
    commit('both', { ...version(sdk.dir, '1.1.0'), [`${sdk.dir}/src/index.ts`]: 'two', ...version(channel.dir, '2.3.0') })
    npm[sdk.name] = new Error('ETIMEDOUT')
    expect(tick()).toEqual([`${channel.name} 2.3.0`])
    expect(lines.join('\n')).toContain('ETIMEDOUT')
  })

  it('a dry run dispatches nothing', () => {
    commit('chat 1.1', { ...version(sdk.dir, '1.1.0'), [`${sdk.dir}/src/index.ts`]: 'two' })
    tick(true)
    expect(dispatched).toEqual([])
    expect(lines.join('\n')).toContain('would publish')
  })
})

describe('ADEV-1312: the registry matches the workflows', () => {
  const root = join(__dirname, '../..')
  it('names every publish workflow that runs on a push, with the path it watches', () => {
    const dir = join(root, '.github/workflows')
    const watched = readdirSync(dir).filter(file => /^publish-.*\.yml$/.test(file)).map(file => {
      const workflow = parse(readFileSync(join(dir, file), 'utf8')) as {
        on: { push?: { paths?: string[] }; workflow_dispatch?: { inputs?: Record<string, unknown> } | null }
      }
      expect(workflow.on).toHaveProperty('workflow_dispatch')
      return {
        workflow: file,
        paths: workflow.on.push?.paths,
        bumps: Boolean(workflow.on.workflow_dispatch?.inputs?.version_bump),
      }
    })
    expect(watched).toEqual(
      PUBLISHED_PACKAGES.map(pkg => ({ workflow: pkg.workflow, paths: [`${pkg.watch}/**`], bumps: pkg.bumps })),
    )
    for (const pkg of PUBLISHED_PACKAGES) {
      expect(JSON.parse(readFileSync(join(root, pkg.dir, 'package.json'), 'utf8')).name).toBe(pkg.name)
    }
  })

  it('runs in the ship tick, after landing and before the deploy', () => {
    const source = readFileSync(join(root, 'scripts/land-and-deploy.ts'), 'utf8')
    const call = source.indexOf('startPackagePublishes({')
    expect(call).toBeGreaterThan(source.indexOf("'--match-head-commit', pr.headRefOid"))
    expect(call).toBeLessThan(source.indexOf('`expected_sha=${sha}`'))
  })
})
