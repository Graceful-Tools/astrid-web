import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BATCH_CHECKS, longestGreen, mainHasTree, planBatch, type BatchPlan, type BatchPr } from '@/scripts/lib/ship-batch'
import { shipTick } from '../helpers/ship-tick'

interface FakeRun { databaseId: number; workflowName: string; branch: string; sha: string; status: string; conclusion: string | null; attempt: number }

/**
 * Real git, with a bare repository as GitHub's. Only the checks are pretend: `ciAnswer` reads the
 * files of the commit under test, as the real ones do.
 */
describe('ADEV-1502: PRs are tested together before any of them merges', () => {
  let root: string
  let work: string
  let runs: FakeRun[]
  let said: string[]
  let ciAnswer: (files: string[], run: FakeRun) => 'success' | 'failure' | 'cancelled'

  const git = (args: string[], cwd = work) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: 'pipe',
    env: {
      ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  })
  const sha = (ref: string) => git(['rev-parse', ref]).trim()
  const branches = () => git(['ls-remote', 'origin', 'refs/heads/ship-batch/*']).split('\n').filter(Boolean).map(line => line.split('/').pop()!)

  const gh = (args: string[]): string => {
    const flag = (name: string) => args[args.indexOf(name) + 1]
    const [area, verb, id] = args
    if (area === 'workflow') {
      const branch = flag('--ref')
      runs.unshift({
        databaseId: runs.length + 1, workflowName: BATCH_CHECKS.find(check => check.file === id)!.name, branch,
        sha: git(['ls-remote', 'origin', `refs/heads/${branch}`]).split(/\s/)[0], status: 'in_progress', conclusion: null, attempt: 1,
      })
      return ''
    }
    if (verb === 'list') return JSON.stringify(runs.filter(run => run.branch === flag('--branch') && run.sha === flag('--commit')))
    const run = runs.find(row => row.databaseId === Number(id))!
    if (verb === 'rerun') Object.assign(run, { status: 'in_progress', conclusion: null, attempt: run.attempt + 1 })
    else if (verb === 'cancel') Object.assign(run, { status: 'completed', conclusion: 'cancelled' })
    else if (verb === 'view') {
      const { job } = BATCH_CHECKS.find(check => check.name === run.workflowName)!
      return JSON.stringify({ jobs: [{ name: job, conclusion: run.conclusion, steps: [{ name: 'the tests', conclusion: run.conclusion }] }] })
    } else throw new Error(`unexpected gh ${args.join(' ')}`)
    return ''
  }
  /** Every running check finishes. */
  const ciFinishes = () => {
    for (const run of runs.filter(row => row.status !== 'completed')) {
      const files = git(['ls-tree', '-r', '--name-only', run.sha]).trim().split('\n')
      Object.assign(run, { status: 'completed', conclusion: ciAnswer(files, run) })
    }
  }

  const pr = (number: number, file: string, content = file, from = 'main'): BatchPr => {
    git(['checkout', '-q', '-B', `pr-${number}`, from])
    writeFileSync(join(work, file), content)
    git(['add', '-A'])
    git(['commit', '-q', '-m', file])
    git(['push', '-q', 'origin', `+pr-${number}`])
    git(['checkout', '-q', 'main'])
    return { number, headRefName: `pr-${number}`, headRefOid: sha(`pr-${number}`), files: [{ path: file }] }
  }
  /** GitHub merges a PR. */
  const merge = (branch: string) => {
    git(['checkout', '-q', 'main'])
    git(['merge', '-q', '--no-ff', '--no-edit', branch])
    git(['push', '-q', 'origin', 'main'])
  }
  const mainMoves = () => { pr(99, 'elsewhere.txt'); merge('pr-99') }

  const pass = (ready: BatchPr[], pending: string[] = [], max = 4): BatchPlan<BatchPr> => {
    git(['fetch', '-q', 'origin'])
    return planBatch({ git, gh, log: line => said.push(line), ready, pending, base: sha('origin/main'), pick: prs => prs.slice(0, max) })
  }
  /** Passes, with CI finishing between them, until the bot stops waiting without an answer. */
  const settle = (ready: BatchPr[]) => {
    for (let i = 0; i < 12; i += 1) {
      const plan = pass(ready)
      if (plan.land.length || plan.blamed || plan.news || !plan.waiting) return plan
      ciFinishes()
    }
    throw new Error(`never settled\n${said.join('\n')}`)
  }
  const numbers = (plan: BatchPlan<BatchPr>) => plan.land.map(({ pr: { number } }) => number)

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ship-batch-'))
    work = join(root, 'work')
    git(['init', '-q', '--bare', '-b', 'main', 'origin.git'], root)
    git(['clone', '-q', join(root, 'origin.git'), 'work'], root)
    git(['checkout', '-q', '-B', 'main'])
    runs = []
    said = []
    ciAnswer = () => 'success'
    writeFileSync(join(work, 'base.txt'), 'base')
    git(['add', '-A'])
    git(['commit', '-q', '-m', 'base'])
    git(['push', '-q', 'origin', 'main'])
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it('replays #1675 with #1676: green apart, red together, caught before merging, and the others land', () => {
    const prs = [pr(1674, 'a.txt'), pr(1675, 'recorded-answer.test'), pr(1676, 'new-answer.ts'), pr(1677, 'b.txt')]
    ciAnswer = files => (files.includes('recorded-answer.test') && files.includes('new-answer.ts') ? 'failure' : 'success')

    const plan = settle(prs)
    expect(numbers(plan)).toEqual([1674, 1675])
    expect(plan.blamed?.pr.number).toBe(1676)
    expect(plan.blamed?.reason).toMatch(/green alone but breaks main together with #1674, #1675: .* › the tests/)
    expect(plan.waiting).toBe(true)

    for (const { pr: next } of plan.land) merge(next.headRefName)
    plan.finish()
    expect(branches()).toEqual([])
    // The held PR is with its agent now. The rest lands on the next batch.
    expect(numbers(settle([prs[3]]))).toEqual([1677])
  })

  it('merges nothing until both checks are green on the whole combination', () => {
    const prs = [pr(1, 'a.txt'), pr(2, 'b.txt')]
    expect(pass(prs)).toMatchObject({ land: [], waiting: true })
    expect(runs.map(run => run.workflowName).sort()).toEqual(['E2E Tests', 'Predeploy Checks'])
    expect(pass(prs)).toMatchObject({ land: [], waiting: true })
    expect(runs).toHaveLength(2)
    ciFinishes()
    const plan = pass(prs)
    expect(numbers(plan)).toEqual([1, 2])
    // Pinned: each merge is made only on the tree it was tested on.
    expect(plan.land[0].onto).toBe(sha('main^{tree}'))
    merge('pr-1')
    expect(plan.land[1].onto).toBe(sha('main^{tree}'))
  })

  it('finds a PR that alone breaks a main it was not tested on', () => {
    const prs = [pr(1, 'a.txt'), pr(2, 'b.txt')]
    mainMoves()
    ciAnswer = files => (files.includes('a.txt') && files.includes('elsewhere.txt') ? 'failure' : 'success')
    const plan = settle(prs)
    expect(numbers(plan)).toEqual([])
    expect(plan.blamed?.pr.number).toBe(1)
    expect(plan.blamed?.reason).toContain('breaks the current main')
  })

  it('lands a lone PR at once when its own checks ran on this main, and tests it when they did not', () => {
    const lone = pr(1, 'a.txt')
    expect(numbers(pass([lone]))).toEqual([1])
    expect(runs).toEqual([])
    mainMoves()
    expect(pass([lone])).toMatchObject({ land: [], waiting: true })
    expect(runs).toHaveLength(2)
  })

  it('blames nobody for a flake', () => {
    const prs = [pr(1, 'a.txt'), pr(2, 'b.txt')]
    ciAnswer = (_files, run) => (run.attempt === 1 ? 'failure' : 'success')
    expect(numbers(settle(prs))).toEqual([1, 2])
  })

  it('blames nobody for a check that never ran', () => {
    const prs = [pr(1, 'a.txt'), pr(2, 'b.txt')]
    ciAnswer = () => 'cancelled'
    pass(prs)
    ciFinishes()
    pass(prs)
    ciFinishes()
    expect(pass(prs)).toMatchObject({ land: [], blamed: null, waiting: true })
    ciAnswer = () => 'success'
    expect(numbers(settle(prs))).toEqual([1, 2])
  })

  it('blames nobody when main is red by itself, says so once, and still lands the PR that fixes it', () => {
    const prs = [pr(1, 'a.txt'), pr(2, 'b.txt')]
    ciAnswer = files => (files.includes('fix.txt') ? 'success' : 'failure')
    const plan = settle(prs)
    expect(plan).toMatchObject({ land: [], blamed: null, waiting: false })
    expect(plan.news).toContain('is red by itself')
    expect(pass(prs)).toMatchObject({ land: [], waiting: false, news: null })

    mainMoves()
    settle(prs)
    const fix = pr(3, 'fix.txt', 'fix', 'pr-1')
    expect(numbers(settle([...prs, fix]))).toEqual([3])
  })

  it('starts again when main, or a PR in the batch, moves while it is tested', () => {
    const prs = [pr(1, 'a.txt'), pr(2, 'b.txt')]
    pass(prs)
    const [first] = branches()
    mainMoves()
    expect(pass(prs)).toMatchObject({ land: [], waiting: true })
    const [second] = branches()
    expect(second).not.toBe(first)
    expect(branches()).toHaveLength(1)
    // The stale batch's runs are stopped rather than paid for.
    expect(runs.filter(run => run.conclusion === 'cancelled')).toHaveLength(2)

    const repushed = pr(2, 'b.txt', 'other content')
    ciFinishes()
    expect(pass([prs[0], repushed])).toMatchObject({ land: [], waiting: true })
    expect(branches()).not.toContain(second)
  })

  it('keeps the batch while one of its PRs waits, and leaves a newcomer for the next one', () => {
    const prs = [pr(1, 'a.txt'), pr(2, 'b.txt')]
    pass(prs)
    ciFinishes()
    expect(pass([prs[0]], [prs[1].headRefOid!])).toMatchObject({ land: [], waiting: true })
    expect(numbers(pass([pr(3, 'c.txt'), ...prs]))).toEqual([1, 2])
  })

  it('leaves out a PR that conflicts with the ones before it', () => {
    const prs = [pr(1, 'same.txt', 'one'), pr(2, 'same.txt', 'two'), pr(3, 'c.txt')]
    expect(numbers(settle(prs))).toEqual([1, 3])
  })

  it('does not believe a batch branch whose merge carries a hand edit', () => {
    const prs = [pr(1, 'a.txt')]
    git(['checkout', '-q', '-B', 'forged', 'main'])
    git(['merge', '-q', '--no-ff', '--no-commit', 'pr-1'])
    writeFileSync(join(work, 'smuggled.txt'), 'x')
    git(['add', '-A'])
    git(['commit', '-q', '-m', 'forged'])
    git(['push', '-q', 'origin', 'forged:refs/heads/ship-batch/forged-1'])
    git(['checkout', '-q', 'main'])
    pass(prs)
    expect(branches()).toEqual([])
  })

  it('says so, and lands it alone, when a PR changes workflow files', () => {
    const workflow = { ...pr(1, 'ci.yml'), files: [{ path: '.github/workflows/ci.yml' }] }
    mainMoves()
    expect(numbers(pass([workflow, pr(2, 'b.txt')]))).toEqual([1])
    expect(said.join('\n')).toContain('NOT tested on the current main')
  })

  it('notices that main moved just before a merge', async () => {
    const tree = sha('main^{tree}')
    const pause = async () => {}
    expect(await mainHasTree(git, tree, pause)).toBe(true)
    mainMoves()
    expect(await mainHasTree(git, tree, pause, 2)).toBe(false)
  })

  it('lands the longest green combination', () => {
    expect(longestGreen([true, true, false, false])).toBe(1)
    expect(longestGreen([false, true, true, false])).toBe(2)
    expect(longestGreen([false, false])).toBeNull()
  })
})

describe('ADEV-1502: the ship bot itself', () => {
  it('tests a PR that is behind main instead of merging it, and looks again soon', async () => {
    const { did, outputs, exitCode } = await shipTick('web', { behindMain: true })
    expect(exitCode).toBe(0)
    expect(did).toEqual([
      'pushed ship-batch/ba7c40000000-1',
      'started predeploy.yml on ship-batch/ba7c40000000-1',
      'started e2e-tests.yml on ship-batch/ba7c40000000-1',
    ])
    expect(outputs).toContain('wait=true')
  })

  it('merges nothing, and fails the job, when the combination cannot be tested', async () => {
    const { did, exitCode } = await shipTick('web', { batchBranchesUnreadable: true })
    expect(did).toEqual([])
    expect(exitCode).toBe(1)
  })

  it('leaves the sibling repositories as they were', async () => {
    const { did } = await shipTick('core', { behindMain: true })
    expect(did[0]).toBe('merged with the core token, pinned to <head>')
  })
})
