/**
 * ADEV-1473: what the ship bot decides today, recorded. Each case is one PR's evidence, put through
 * the real `scripts/land-and-deploy.ts` on the web path and on the sibling-repository path
 * (astrid-core, and astrid-android as a repository the lander token does not cover).
 *
 * This is a record, not a wish. Where the paths disagree the case says so in `differs`, with the task
 * that will settle it when the difference looks unintended. A change that moves an answer or a reason
 * fails here on every path it moved, and on no path it missed, which is the point: a fix to one path
 * shows whether the other got it too.
 */
import { describe, expect, it } from 'vitest'
import { HEAD, OTHER, shipTick, type Check, type ShipCase, type ShipPath, type TickResult } from '../helpers/ship-tick'

const PATHS: ShipPath[] = ['web', 'core', 'android']

/** The tick's answer about the PR, in one vocabulary for every path. */
function answersOf({ said, did, outputs, exitCode, report }: TickResult): string[] {
  const answers = [
    ...did.flatMap(line => /^merged with .*/.exec(line) ?? []),
    ...said.flatMap(line => /could not land.*?: (.*)/.exec(line)?.slice(1).map(why => `not merged: ${why}`) ?? []),
    ...said.flatMap(line => /^the PR held back — (.*)/.exec(line)?.slice(1).map(why => `held: ${why}`) ?? []),
    ...did.filter(line => line === 'marked the PR ready for review'),
    ...did.flatMap(line => /cannot land because (.*)\.$/.exec(line)?.slice(1).map(why => `sent back: ${why}`) ?? []),
    ...did.flatMap(line => /needs a person: (.*)$/.exec(line)?.slice(1).map(why => `asked the owner: ${why}`) ?? []),
    ...(outputs.includes('wait=true') ? ['looks again soon'] : []),
    ...(exitCode ? [`exit ${exitCode}`] : []),
  ]
  // Words and the board must agree: each of these also moves the task.
  if (answers.some(a => a.startsWith('sent back'))) expect(did).toContain('moved the task to ready')
  if (answers.some(a => a.startsWith('asked the owner'))) expect(did).toContain('moved the task to ready, assigned to owner-1')
  if (!answers.length) return [`skipped: ${/the PR — (.*)/.exec(report)?.[1] ?? 'without a word'}`]
  return answers
}

const passed: Check = { name: 'unit', bucket: 'pass' }
const review = (bucket: string): Check => ({ name: 'agent-security-review', bucket, workflow: 'Agent Security Review' })
const macos = (endedMinutesAgo: number): Check => ({ name: 'macos', bucket: 'cancel', endedMinutesAgo })
const WORKFLOW = ['.github/workflows/ci.yml']

const noHandoff = (why: string) => `held: cloud handoff is absent, stale, or no longer eligible on the Astrid board (${why})`
const wrongBranch = 'branch names ADEV-3, the handoff is on the task: rename the branch to agent/<agent>/ADEV-1-…'
const noLander = 'held: changes .github/workflows/ci.yml — this run cannot merge workflow files: it holds no workflow lander token ' +
  '(ASTRID_LANDER_GH_TOKEN) for this repository. The Agent ship job holds one for astrid-web and astrid-core only, and a local dry run never does'
const permissions = '.github/workflows/ci.yml changes token permissions — a person approves this one in Astrid'
const tapLands = 'Option 1 lets the ship bot merge it at this commit.'
const tapMayNotLand = 'The ship bot cannot merge workflow files in this run, so if it stays open after your answer, merge it on GitHub.'
const merged = (token: string) => [`merged with the ${token} token, pinned to <head>`]
const ownToken = { web: merged('job'), core: merged('core'), android: merged('sibling') }

interface Recorded {
  name: string
  given: ShipCase
  /** The ship job minted no lander token. */
  lander?: false
  /** One list when every path answers alike. */
  today: string[] | Record<ShipPath, string[]>
  /** Why the paths answer differently. */
  differs?: string
}

const CASES: Recorded[] = [
  {
    name: 'ready to land',
    given: {},
    today: ownToken,
    differs: 'intended: each repository is merged with its own token',
  },
  {
    name: 'the head moved after its checks were read',
    given: { headMovedBeforeMerge: true },
    today: ['not merged: Head branch was modified. Review and try the merge again.'],
  },
  {
    name: 'no handoff marker',
    given: { marked: null },
    today: {
      web: [noHandoff('no AWAITING-DEPLOY marker with a 7–40 hex sha in the task comments')],
      core: [noHandoff("the task's newest handoff is missing, not AWAITING-MERGE: the PR")],
      android: [noHandoff("the task's newest handoff is missing, not AWAITING-MERGE: the PR")],
    },
    differs: 'intended: the marker is a different line',
  },
  {
    name: 'stale marker: it names another commit',
    given: { marked: OTHER },
    today: [
      noHandoff('marker sha <other> names another commit than head <head>'),
      'sent back: marker sha <other> names another commit than head <head>',
    ],
  },
  {
    name: 'short sha that the head starts with',
    given: { marked: HEAD.slice(0, 8) },
    today: ownToken,
    differs: 'intended: each repository is merged with its own token (ADEV-1480: a short sha names the head)',
  },
  {
    name: 'the head is the marked commit plus a clean merge of main',
    given: { marked: OTHER, headIsMainMergeOfMarked: true },
    today: ownToken,
    differs: 'intended: each repository is merged with its own token',
  },
  {
    name: 'the head is the marked commit plus a merge of main with a hand edit in it',
    given: { marked: OTHER, headIsMainMergeOfMarked: true, mergeHasHandEdit: true },
    today: [
      noHandoff('marker sha <other> names another commit than head <head>'),
      'sent back: marker sha <other> names another commit than head <head>',
    ],
  },
  {
    // ADEV-1705: #1791, whose branch was named after the iOS report its web task came from.
    name: 'the branch names another task, which has no handoff',
    given: { branch: 'agent/claude-code/ADEV-3-work' },
    today: {
      web: [
        noHandoff('no AWAITING-DEPLOY marker with a 7–40 hex sha in the task comments'),
        'sent back: the ship bot does not take the branch name agent/claude-code/ADEV-3-work, the handoff is on the task: ' +
          'an agent branch is agent/<agent>/ADEV-1-…',
      ],
      core: [noHandoff(wrongBranch), `sent back: ${wrongBranch}`],
      android: [noHandoff(wrongBranch), `sent back: ${wrongBranch}`],
    },
    differs: 'intended: the same answer; a sibling marker names its PR, so that path finds the task from the PR',
  },
  {
    name: 'a failed check',
    given: { checks: [passed, { name: 'e2e', bucket: 'fail' }], mergeState: 'UNSTABLE' },
    today: ['held: merge state UNSTABLE', 'sent back: its checks finished red (e2e)'],
  },
  {
    name: 'a failed check that GitHub does not count against the merge state',
    given: { checks: [passed, { name: 'e2e', bucket: 'fail' }] },
    today: ['held: red: e2e', 'sent back: its checks finished red (e2e)'],
  },
  {
    name: 'a failed check that is red on main too',
    given: { checks: [passed, { name: 'e2e', bucket: 'fail' }], redOnMain: ['e2e'] },
    today: ['held: red: e2e'],
  },
  {
    name: 'a pending check',
    given: { checks: [passed, { name: 'e2e', bucket: 'pending' }] },
    today: ['held: checks still running (1) — the next tick can land it', 'looks again soon'],
  },
  {
    name: 'a pending check that main requires',
    given: { checks: [passed, { name: 'e2e', bucket: 'pending' }], mergeState: 'BLOCKED' },
    today: ['held: merge state BLOCKED', 'looks again soon'],
  },
  {
    name: 'no check has reported',
    given: { checks: [] },
    today: ['held: no check has reported yet', 'looks again soon'],
  },
  {
    name: 'a check cancelled 10 minutes ago, inside its grace period',
    given: { checks: [passed, macos(10)] },
    today: {
      web: ['held: red: macos', 'sent back: its checks finished red (macos)'],
      core: ['held: red: macos', 'looks again soon'],
      android: ['held: red: macos', 'looks again soon'],
    },
    differs: 'intended: only astrid-core re-runs a cancelled job by itself (rerun-unacquired.yml, ADEV-1345)',
  },
  {
    name: 'a check cancelled 31 minutes ago, outside its grace period',
    given: { checks: [passed, macos(31)] },
    today: ['held: red: macos', 'sent back: its checks finished red (macos)'],
  },
  {
    name: 'a conflict with main',
    given: { mergeable: 'CONFLICTING', mergeState: 'DIRTY' },
    today: ['held: not mergeable (CONFLICTING)', 'sent back: it conflicts with main'],
  },
  {
    name: 'a finished draft',
    given: { isDraft: true },
    today: [
      'held: mergeability not computed yet — the next tick can land it',
      'marked the PR ready for review',
      'looks again soon',
    ],
  },
  {
    name: 'a workflow change that needs a person',
    given: { files: WORKFLOW, patch: '+permissions:', checks: [passed, review('pass')] },
    today: {
      web: [`held: ${permissions}`],
      core: [`held: ${permissions}`, `asked the owner: ${permissions}. ${tapLands}`],
      android: [`held: ${permissions}`, `asked the owner: ${permissions}. ${tapMayNotLand}`],
    },
    differs: 'intended: on web the landing sweep reads it first (ADEV-325), and only web and core have a lander token',
  },
  {
    name: 'a workflow change the owner approved',
    given: { files: WORKFLOW, patch: '+permissions:', checks: [passed, review('pass')], ownerApproved: true },
    today: { web: merged('lander'), core: merged('lander'), android: [noLander] },
    differs: 'intended: the lander token covers astrid-web and astrid-core only',
  },
  {
    name: 'a workflow change the owner approved, with no lander token minted',
    given: { files: WORKFLOW, patch: '+permissions:', checks: [passed, review('pass')], ownerApproved: true },
    lander: false,
    today: [noLander],
  },
  {
    name: 'a sensitive path with no security review',
    given: { files: ['package.json'] },
    today: {
      web: ['held: changes package.json — waiting for the agent-security-review check', 'looks again soon'],
      core: [
        'held: changes package.json — waiting for the agent-security-review check',
        `asked the owner: changes package.json, and <repo> runs no agent-security-review to vouch for it. ${tapLands}`,
        'looks again soon',
      ],
      android: [
        'held: changes package.json — waiting for the agent-security-review check',
        `asked the owner: changes package.json, and <repo> runs no agent-security-review to vouch for it. ${tapLands}`,
        'looks again soon',
      ],
    },
    differs: 'intended: only astrid-web runs that review (ADEV-1362)',
  },
  {
    name: 'a sensitive path whose security review passed',
    given: { files: ['package.json'], checks: [passed, review('pass')] },
    today: ownToken,
    differs: 'intended: each repository is merged with its own token',
  },
  {
    name: 'BLOCKED for the token that lists, CLEAN for the token that merges',
    given: {
      files: WORKFLOW, checks: [passed, review('pass')], mergeState: 'BLOCKED', asLander: { mergeStateStatus: 'CLEAN' },
    },
    today: { web: merged('lander'), core: merged('lander'), android: [noLander] },
    differs: 'intended: the lander token covers astrid-web and astrid-core only',
  },
  {
    name: 'CLEAN for the token that merges only because it reads past a required review',
    given: {
      files: WORKFLOW, checks: [passed, review('pass')], mergeState: 'BLOCKED',
      asLander: { mergeStateStatus: 'CLEAN', reviewDecision: 'REVIEW_REQUIRED' },
    },
    today: { web: ['held: merge state BLOCKED'], core: ['held: merge state BLOCKED'], android: [noLander] },
    differs: 'intended: the lander token covers astrid-web and astrid-core only',
  },
  {
    name: 'a PR into a branch other than main',
    given: { base: 'feature' },
    today: {
      web: ['held: PR targets feature, not main'],
      core: ['held: not an agent handoff into main (agent/claude-code/ADEV-1-work): PR targets feature, not main'],
      android: ['held: not an agent handoff into main (agent/claude-code/ADEV-1-work): PR targets feature, not main'],
    },
    differs: 'intended: the same hold (ADEV-1483); the sibling path names the branch as well',
  },
  {
    name: 'the task the branch names cannot be read',
    given: { taskStatus: 404 },
    today: {
      web: [noHandoff('task the task could not be read (HTTP 404)')],
      core: ['skipped: task the task could not be read (HTTP 404)'],
      android: ['skipped: task the task could not be read (HTTP 404)'],
    },
    differs: 'intended: one reason, which web logs as a hold and the sibling path lists in its report',
  },
  {
    name: 'the comments of the task cannot be read',
    given: { commentsStatus: 500 },
    today: {
      web: [noHandoff('the comments of task the task could not be read (HTTP 500)')],
      core: ['skipped: the comments of task the task could not be read (HTTP 500)'],
      android: ['skipped: the comments of task the task could not be read (HTTP 500)'],
    },
    differs: 'intended: one reason, which web logs as a hold and the sibling path lists in its report',
  },
]

const onPath = (today: Recorded['today'], path: ShipPath) => (Array.isArray(today) ? today : today[path])

describe('ADEV-1473: the ship bot decides this today', () => {
  describe.each(CASES)('$name', ({ given, lander, today, differs }) => {
    it.each(PATHS)('on the %s path', async path => {
      expect(answersOf(await shipTick(path, given, { lander }))).toEqual(onPath(today, path))
    })

    it('changes nothing in a dry run', async () => {
      for (const path of PATHS) expect((await shipTick(path, given, { lander, dryRun: true })).did).toEqual([])
    })

    it('says why, exactly when the paths differ', () => {
      const answers = new Set(PATHS.map(path => JSON.stringify(onPath(today, path))))
      expect(answers.size > 1).toBe(differs !== undefined)
    })
  })
})

describe('ADEV-1473: what follows the decision', () => {
  it('a landed web PR waits in Testing for its deploy', async () => {
    const { said, did, exitCode } = await shipTick('web', {})
    expect(exitCode).toBe(0)
    expect(said).toEqual([
      'landed the PR (agent/claude-code/ADEV-1-work)',
      'moved the task to Testing — <head> is on main',
      'the task awaits its deploy: production does not serve <head> yet',
    ])
    expect(did).toEqual(['merged with the job token, pinned to <head>', 'moved the task to testing'])
  })

  it.each([
    { path: 'core', how: 'at the marked commit', given: {} },
    { path: 'android', how: 'at the marked commit', given: {} },
    // ADEV-1482: landing it is half the job; its task must not stay in Doing.
    { path: 'core', how: 'at a clean merge of main', given: { marked: OTHER, headIsMainMergeOfMarked: true } },
    { path: 'android', how: 'at a clean merge of main', given: { marked: OTHER, headIsMainMergeOfMarked: true } },
  ] as const)('a $path PR landed $how is reported merged, because nothing deploys it', async ({ path, given }) => {
    const { said, did, exitCode } = await shipTick(path, given)
    expect(exitCode).toBe(0)
    expect(said).toEqual([
      'landed the PR (agent/claude-code/ADEV-1-work)',
      'moved the task to Testing — the PR merged as <main>',
    ])
    expect(did).toEqual([
      ...ownToken[path],
      expect.stringMatching(/^commented: ✅ Merged: the PR landed as merge commit `<main>`/),
      'moved the task to testing',
    ])
  })

  it.each(PATHS)('a dry run says what it would land on the %s path', async path => {
    const { said, exitCode } = await shipTick(path, {}, { dryRun: true })
    expect(exitCode).toBe(0)
    expect(said[0]).toBe('would land the PR (agent/claude-code/ADEV-1-work)')
  })

  it.each(PATHS)('a dry run says what it would send back on the %s path', async path => {
    const { said } = await shipTick(path, { mergeable: 'CONFLICTING' }, { dryRun: true })
    expect(said).toContain('would send the task back to Ready — the PR: it conflicts with main')
  })
})

describe('ADEV-1484: a PR whose task or comments cannot be read holds only itself', () => {
  describe.each<[string, ShipCase]>([
    ['task', { taskStatus: 404 }],
    ['comments', { commentsStatus: 500 }],
  ])('unreadable %s', (_what, given) => {
    it.each(PATHS)('a ready PR in the same run still lands on the %s path', async path => {
      const { did, report, exitCode } = await shipTick(path, { ...given, withReadyNeighbour: true })
      expect(exitCode).toBe(0)
      // Nothing is merged, commented or moved for the unreadable one.
      expect(did).toEqual(['merged the neighbour'])
      expect(report).toContain('could not be read (HTTP')
    })
  })
})

/** Migrations are astrid-web's alone: a sibling repository has no deploy to hold. */
describe('ADEV-1473: a pending migration on the merged main', () => {
  it('holds the deploy, not the landing, and asks for approval of that commit', async () => {
    const { said, did, exitCode } = await shipTick('web', { migrations: { '1_drop': 'DROP TABLE "Old";' } })
    expect(exitCode).toBe(3)
    expect(said).toContain('not deploying — destructive pending migration — it applies during the deploy, before the new code is live: ' +
      'DROP TABLE in prisma/migrations/1_drop/migration.sql: `DROP TABLE "Old"` — Jon\'s call')
    expect(did).toEqual([
      'merged with the job token, pinned to <head>',
      'asked for approval to migrate <main>',
      'moved the task to testing',
    ])
  })

  it('does not hold an additive one', async () => {
    const { said, did, exitCode } = await shipTick('web',
      { migrations: { '1_add': 'ALTER TABLE "Task" ADD COLUMN "note" TEXT;' } }, { dryRun: true })
    expect(exitCode).toBe(0)
    expect(said).toContain('all pending migrations are additive — they ship with this deploy')
    expect(did).toEqual([])
  })
})
