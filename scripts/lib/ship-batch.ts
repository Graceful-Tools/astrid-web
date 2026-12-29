/**
 * ADEV-1502: test the PRs a tick would land TOGETHER, on top of today's `main`, before merging any.
 *
 * Each PR is green against the `main` it branched from. On 2026-12-29 #1675 and #1676 were each
 * green and broke `main` once both were in, and no deploy could pass for 40 minutes. So the ship bot
 * builds the exact merges it is about to make, pushes them as a `ship-batch/` branch, and lands the
 * PRs only once the existing check workflows are green on it.
 *
 * Nothing is remembered between passes. The branches are the state, and each pass reads them again:
 *
 *   ship-batch/<id>-<n>   main plus the batch's first n PRs. The highest n is the whole batch; the
 *                         shorter ones exist only while a red batch is being narrowed down
 *   ship-batch/<id>-red   main itself fails with none of these PRs in it, so nobody is to blame.
 *                         Those heads are not tried again until main moves
 *
 * A branch is believed only when every commit on it is a merge git makes by itself of a PR head that
 * is still ready to land, starting at the current `main` (`readSteps`). A hand-made one is deleted.
 *
 * `git`, `gh` and `log` are passed in, so tests drive this on a real repository with fake checks.
 */
import { changesWorkflowFiles } from './cloud-handoff'
import { isAncestor, isCleanMerge, type Git } from './main-merge-range'

export const SHIP_BATCH_PREFIX = 'ship-batch/'

/**
 * What a batch must pass. Both workflows can be started by hand, so testing a batch needs no
 * workflow of its own. `job` is the one job that decides: a red one beside it holds nothing.
 */
export const BATCH_CHECKS = [
  // Types, lint, unit tests, the build and check:bundle.
  { file: 'predeploy.yml', name: 'Predeploy Checks', job: 'Run Predeploy Checks', inputs: ['-f', 'mode=standard'] },
  { file: 'e2e-tests.yml', name: 'E2E Tests', job: 'authenticated-critical', inputs: [] },
] as const

type BatchCheck = (typeof BATCH_CHECKS)[number]

export interface BatchPr {
  number: number
  headRefName: string
  headRefOid?: string
  files?: Array<{ path: string }>
}

/** `main` once PRs up to and including `head` are merged. */
export interface BatchStep {
  sha: string
  head: string
}

export interface BatchIo {
  git: Git
  gh: (args: string[]) => string
  log: (line: string) => void
}

export interface BatchPlan<T extends BatchPr> {
  /** Merge these now, in order. `onto` is the tree `main` must have just before; null is unchecked. */
  land: Array<{ pr: T; onto: string | null }>
  /** The PR that broke the combination, and why. */
  blamed: { pr: T; reason: string } | null
  /** Something is running, or another batch is ready to be tried: look again soon. */
  waiting: boolean
  /** Said once, when `main` turns out to be red by itself. */
  news: string | null
  /** Tidy up a batch that has its answer. Call it after landing. */
  finish: () => void
}

type CheckState =
  | { state: 'missing' | 'running' | 'green' }
  | { state: 'red'; why: string }

interface Run {
  databaseId: number
  workflowName: string
  status: string
  conclusion: string | null
  attempt?: number
  url?: string
}

interface Job {
  name: string
  conclusion: string | null
  steps?: Array<{ name: string; conclusion: string | null }>
}

interface Ref {
  name: string
  sha: string
  id: string
  /** How many PRs it holds, or null for a `-red` one. */
  count: number | null
}

const IDENTITY = ['-c', 'user.name=Astrid ship bot', '-c', 'user.email=ship-bot@users.noreply.github.com']
const treeOf = (git: Git, commit: string) => git(['rev-parse', `${commit}^{tree}`]).trim()

/** The merges the ship bot would make, one per PR. A PR that conflicts with the ones before it is left out. */
export function buildSteps<T extends BatchPr>(git: Git, base: string, prs: T[]): { steps: BatchStep[]; left: T[] } {
  const steps: BatchStep[] = []
  const left: T[] = []
  let tip = base
  for (const pr of prs) {
    let tree: string
    try {
      tree = git(['merge-tree', '--write-tree', '--no-messages', tip, pr.headRefOid!]).trim().split('\n')[0]
    } catch {
      left.push(pr) // merge-tree exits 1 on a conflict
      continue
    }
    tip = git([...IDENTITY, 'commit-tree', tree, '-p', tip, '-p', pr.headRefOid!, '-m', `Test #${pr.number} together (ADEV-1502)`]).trim()
    steps.push({ sha: tip, head: pr.headRefOid! })
  }
  return { steps, left }
}

/** The steps a batch branch holds, or null when it is not `count` clean merges on top of `base`. */
export function readSteps(git: Git, tip: string, base: string, count: number): BatchStep[] | null {
  const steps: BatchStep[] = []
  let at = tip
  try {
    for (let i = 0; i < count; i += 1) {
      const parents = git(['rev-parse', `${at}^@`]).trim().split('\n')
      if (parents.length !== 2 || !isCleanMerge(git, { sha: at, parents })) return null
      steps.unshift({ sha: at, head: parents[1] })
      at = parents[0]
    }
  } catch {
    return null
  }
  return at === base ? steps : null
}

/**
 * What the shorter combinations say about a red batch. `green[k]` is main plus the first k PRs.
 * The longest green one is safe to land, and the PR after it is the one that breaks it.
 */
export function longestGreen(green: boolean[]): number | null {
  const at = green.lastIndexOf(true)
  return at === -1 ? null : at
}

function readRefs(git: Git): Ref[] {
  return git(['ls-remote', 'origin', `refs/heads/${SHIP_BATCH_PREFIX}*`]).split('\n').filter(Boolean).flatMap(line => {
    const [sha, ref] = line.split(/\s+/)
    const name = ref.replace('refs/heads/', '')
    const parts = /^ship-batch\/(.+)-(\d+|red)$/.exec(name)
    return [{ sha, name, id: parts?.[1] ?? name, count: parts && parts[2] !== 'red' ? Number(parts[2]) : null }]
  })
}

const refName = (id: string, suffix: number | 'red') => `${SHIP_BATCH_PREFIX}${id}-${suffix}`

/** One pass over the batch: start it, look at it, or answer. Throws when git or gh cannot say. */
export function planBatch<T extends BatchPr>(input: BatchIo & {
  /** Every PR that may land now, in order. */
  ready: T[]
  /** Heads whose PR is only waiting (checks, mergeability). A batch holding one waits with it. */
  pending: string[]
  /** `origin/main`. */
  base: string
  /** How many go together, and the rule that a migration lands alone (`landBatch`). */
  pick: (ready: T[]) => T[]
}): BatchPlan<T> {
  const { git, gh, log, ready, pending, base, pick } = input
  const byHead = new Map(ready.flatMap(pr => (pr.headRefOid ? [[pr.headRefOid, pr] as const] : [])))
  const names = (heads: string[]) => heads.map(head => (byHead.has(head) ? `#${byHead.get(head)!.number}` : head.slice(0, 8))).join(', ')

  // By branch as well: main's own commit also carries every deploy and ship run dispatched on it.
  const runsOf = (sha: string, name: string) => JSON.parse(gh(['run', 'list', '--branch', name, '--commit', sha, '--event', 'workflow_dispatch',
    '--limit', '20', '--json', 'databaseId,workflowName,status,conclusion,attempt,url'])) as Run[]

  const push = (sha: string, name: string) => { git(['push', '--quiet', '--no-verify', 'origin', `${sha}:refs/heads/${name}`]) }

  /** Delete branches and stop whatever still runs on them. A leftover harms nothing: the next pass drops it. */
  const drop = (refs: Array<{ name: string; sha: string }>) => {
    for (const ref of refs) {
      try {
        for (const run of runsOf(ref.sha, ref.name).filter(row => row.status !== 'completed')) {
          gh(['run', 'cancel', String(run.databaseId)])
        }
      } catch { /* finished meanwhile */ }
      try {
        git(['push', '--quiet', '--no-verify', 'origin', '--delete', `refs/heads/${ref.name}`])
      } catch { /* already gone */ }
    }
  }

  const askCheck = (runs: Run[], check: BatchCheck): CheckState => {
    const run = runs.find(row => row.workflowName === check.name) // newest first
    if (!run) return { state: 'missing' }
    if (run.status !== 'completed') return { state: 'running' }
    if (run.conclusion === 'success') return { state: 'green' }
    const { jobs } = JSON.parse(gh(['run', 'view', String(run.databaseId), '--json', 'jobs'])) as { jobs: Job[] }
    const job = jobs.find(row => row.name === check.job)
    if (job?.conclusion === 'success') return { state: 'green' }
    // Cancelled, or no runner: that says nothing about the code, so ask again until it answers.
    // A failure is asked once more too, so a flake neither holds a batch nor blames a PR.
    const answered = job?.conclusion === 'failure' || job?.conclusion === 'timed_out'
    if (!job || !answered || (run.attempt ?? 1) < 2) {
      gh(['run', 'rerun', String(run.databaseId), ...(answered ? ['--failed'] : [])])
      return { state: 'running' }
    }
    const step = job.steps?.find(row => row.conclusion === 'failure')?.name
    return { state: 'red', why: `${check.name}${step ? ` › ${step}` : ''}${run.url ? ` (${run.url})` : ''}` }
  }

  /** The state of one combination, starting whatever has not been started on it. */
  const ask = (sha: string, name: string): CheckState => {
    const runs = runsOf(sha, name)
    const states = BATCH_CHECKS.map(check => ({ check, answer: askCheck(runs, check) }))
    const red = states.find(row => row.answer.state === 'red')
    if (red) return red.answer
    const missing = states.filter(row => row.answer.state === 'missing')
    for (const { check } of missing) gh(['workflow', 'run', check.file, '--ref', name, ...check.inputs])
    return { state: missing.length || states.some(row => row.answer.state === 'running') ? 'running' : 'green' }
  }

  const plan = (rest: Partial<BatchPlan<T>>): BatchPlan<T> =>
    ({ land: [], blamed: null, waiting: false, news: null, finish: () => {}, ...rest })

  /** The first `count` PRs of a tested batch, each with the tree `main` must have before it. */
  const landing = (steps: BatchStep[], count: number) => steps.slice(0, count).map((step, i) => ({
    pr: byHead.get(step.head)!, onto: treeOf(git, i === 0 ? base : steps[i - 1].sha),
  }))

  const refs = readRefs(git)
  const triedOnRedMain = new Set<string>()
  let current: { id: string; steps: BatchStep[]; refs: Ref[] } | null = null
  for (const id of new Set(refs.map(ref => ref.id))) {
    const group = refs.filter(ref => ref.id === id)
    const red = group.find(ref => ref.count === null && ref.name === refName(id, 'red'))
    const whole = group.reduce((a, b) => ((b.count ?? -1) > (a.count ?? -1) ? b : a))
    if (red) {
      const steps = stepsBackTo(git, red.sha, base)
      if (steps) {
        for (const step of steps) triedOnRedMain.add(step.head)
        continue
      }
    }
    const steps = !red && whole.count ? readSteps(git, whole.sha, base, whole.count) : null
    const live = steps?.every(step => byHead.has(step.head) || pending.includes(step.head))
    if (steps && live && !current) current = { id, steps, refs: group }
    else {
      log(`  dropping ${id}: main or one of its PRs has moved on`)
      drop(group)
    }
  }

  if (!current) {
    const candidates = ready.filter(pr => pr.headRefOid && !triedOnRedMain.has(pr.headRefOid))
    if (candidates.length < ready.length) log(`  main is red by itself: ${ready.length - candidates.length} PR(s) wait until it moves`)
    const first = pick(candidates)[0]
    if (!first) return plan({})
    const testedAlready = (pr: T) => isAncestor(git, base, pr.headRefOid!)
    if (changesWorkflowFiles(first.files).length) {
      // The job's own token may not push a workflow change, and the lander token is kept to merging.
      log(`  #${first.number} changes workflow files: it lands alone${testedAlready(first) ? '' : ', NOT tested on the current main'}`)
      return plan({ land: [{ pr: first, onto: null }] })
    }
    const { steps, left } = buildSteps(git, base, pick(candidates).filter(pr => !changesWorkflowFiles(pr.files).length))
    for (const pr of left) log(`  #${pr.number} conflicts with the PRs before it: left out of this batch`)
    if (!steps.length) return plan({})
    // Its checks ran on exactly this tree, so there is nothing more to learn.
    if (steps.length === 1 && testedAlready(byHead.get(steps[0].head)!)) return plan({ land: landing(steps, 1) })

    const tip = steps[steps.length - 1].sha
    const id = tip.slice(0, 12)
    push(tip, refName(id, steps.length))
    ask(tip, refName(id, steps.length))
    log(`  testing ${names(steps.map(step => step.head))} together on ${base.slice(0, 8)} (${refName(id, steps.length)})`)
    return plan({ waiting: true })
  }

  const { id, steps, refs: group } = current
  const members = names(steps.map(step => step.head))
  const count = steps.length
  const whole = ask(steps[count - 1].sha, refName(id, count))
  const finish = () => drop(group)
  const wait = (why: string) => {
    log(`  ${members}: ${why}`)
    return plan({ waiting: true })
  }

  if (whole.state === 'running') return wait('still being tested together')
  const blocked = steps.filter(step => !byHead.has(step.head))
  if (blocked.length) return wait(`${names(blocked.map(step => step.head))} is waiting on its own checks`)
  if (whole.state === 'green') {
    log(`  ${members}: green together on ${base.slice(0, 8)}`)
    return plan({ land: landing(steps, count), finish })
  }

  // Red together. Ask main by itself and every shorter combination, side by side.
  const shorter = [base, ...steps.slice(0, -1).map(step => step.sha)].map((sha, k) => {
    const name = refName(id, k)
    if (!group.some(ref => ref.name === name)) push(sha, name)
    return ask(sha, name)
  })
  if (shorter.some(answer => answer.state === 'running')) return wait('red together; finding which one breaks it')

  const safe = longestGreen(shorter.map(answer => answer.state === 'green'))
  if (safe === null) {
    push(steps[count - 1].sha, refName(id, 'red'))
    drop(group)
    const why = shorter[0].state === 'red' ? shorter[0].why : ''
    const news = `main (\`${base.slice(0, 8)}\`) is red by itself: ${why}. ${members} wait until it moves; nobody was sent back. ` +
      'A PR that fixes main still lands.'
    log(`  ⚠️  ${news}`)
    return plan({ news, waiting: ready.length > count })
  }
  const next = safe + 1 === count ? whole : shorter[safe + 1]
  const before = steps.slice(0, safe).map(step => step.head)
  const pr = byHead.get(steps[safe].head)!
  const reason = `it is green alone but breaks ${before.length ? `main together with ${names(before)}` : `the current main (\`${base.slice(0, 8)}\`)`}: ` +
    `${next.state === 'red' ? next.why : 'its checks failed'}`
  log(`  #${pr.number}: ${reason}`)
  return plan({ land: landing(steps, safe), blamed: { pr, reason }, waiting: ready.length > safe + 1, finish })
}

/** The steps from `tip` down to `base`, however many there are (a red batch's name has no count). */
function stepsBackTo(git: Git, tip: string, base: string): BatchStep[] | null {
  for (let count = 1; count <= 10; count += 1) {
    const steps = readSteps(git, tip, base, count)
    if (steps) return steps
  }
  return null
}

/**
 * Is `main` still exactly what was tested? Asked just before each merge, because another session may
 * merge at any time. GitHub can take a moment to show a merge it has just made, so ask a few times.
 */
export async function mainHasTree(git: Git, tree: string, pause: () => Promise<unknown>, tries = 4): Promise<boolean> {
  for (let i = 0; i < tries; i += 1) {
    if (i) await pause()
    git(['fetch', 'origin', '--quiet'])
    if (treeOf(git, 'origin/main') === tree) return true
  }
  return false
}
