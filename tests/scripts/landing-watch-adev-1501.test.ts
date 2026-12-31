/**
 * ADEV-1501: one task says that finished web work has stopped reaching production.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  LANDING_TASK_TITLE,
  confirmedFailure,
  failureDetail,
  isBeingWorked,
  landableSince,
  landingChatMessage,
  landingDescription,
  lastLanding,
  openLandingTask,
  overduePrs,
  planLanding,
  repeatedFailure,
  replayRuns,
  type LandablePr,
  type LandingProblems,
  type WorkflowRun,
} from '../../scripts/lib/landing-watch'
import { mergeApprovalRequestComment, mergeApprovedAt, personApprovedMerge } from '../../scripts/lib/cloud-handoff'

const NOW = new Date('2026-12-29T17:00:00Z')
beforeAll(() => { vi.useFakeTimers(); vi.setSystemTime(NOW) })
afterAll(() => { vi.useRealTimers() })
let nextId = 1
const run = (completedAt: string, conclusion: string): WorkflowRun => {
  const id = nextId++
  return { id, conclusion, completedAt: `2026-12-29T${completedAt}Z`, url: `https://github.test/runs/${id}` }
}
const pr = (number: number, since: string): LandablePr =>
  ({ number, url: `https://github.test/pull/${number}`, identifier: `ADEV-${number}`, landableSince: new Date(`2026-12-29T${since}Z`) })
const problems = (over: Partial<LandingProblems> = {}): LandingProblems => ({ ship: null, deploy: null, waiting: [], overdue: [], ...over })
const shipFailure = { ...run('16:34:40', 'failure'), step: 'ship → Land eligible handoffs', error: 'land-and-deploy failed: HTTP 404' }

describe('ADEV-1501: two failures in a row', () => {
  it('is stuck when the last two runs failed, and names the newest', () => {
    const newest = run('16:34:40', 'failure')
    expect(repeatedFailure([run('16:14:41', 'success'), newest, run('16:33:28', 'timed_out')], NOW)).toBe(newest)
  })

  it('is not stuck after one failure, or once a run succeeds', () => {
    expect(repeatedFailure([run('16:14:41', 'success'), run('16:33:28', 'failure')], NOW)).toBeNull()
    expect(repeatedFailure([run('16:33:28', 'failure'), run('16:34:40', 'failure'), run('16:50:00', 'success')], NOW)).toBeNull()
    expect(repeatedFailure([run('16:33:28', 'failure')], NOW)).toBeNull()
  })

  it('looks past skipped and cancelled runs, which neither fail nor recover', () => {
    const between = [run('16:33:50', 'skipped'), run('16:34:00', 'cancelled'), run('16:59:00', 'skipped')]
    expect(repeatedFailure([run('16:33:28', 'failure'), ...between, run('16:34:40', 'failure')], NOW)).not.toBeNull()
    expect(repeatedFailure([run('16:20:00', 'success'), ...between, run('16:34:40', 'failure')], NOW)).toBeNull()
  })
})

describe('ADEV-1505: a run list that comes back incomplete is not an outage', () => {
  // 2026-12-30 00:43 UTC: one read in six left out the seven deploys that had succeeded since.
  const failures = [run('16:20:00', 'failure'), run('16:30:00', 'failure')]
  const recovered = [...failures, run('16:45:00', 'success')]
  const reads = (...pages: WorkflowRun[][]) => vi.fn(async () => pages.shift() ?? [])

  it('ADEV-1505: a second read that shows a later success clears the failure', async () => {
    const read = reads(failures, recovered)
    expect(await confirmedFailure(read, async () => {}, () => NOW)).toBeNull()
    expect(read).toHaveBeenCalledTimes(2)
  })

  it('ADEV-1505: still alerts when the second read adds nothing or is itself incomplete', async () => {
    expect(await confirmedFailure(reads(failures, failures), async () => {}, () => NOW)).toEqual(failures[1])
    expect(await confirmedFailure(reads(failures, []), async () => {}, () => NOW)).toEqual(failures[1])
  })

  it('ADEV-1505: a healthy first read is not read again', async () => {
    const read = reads(recovered)
    const wait = vi.fn(async () => {})
    expect(await confirmedFailure(read, wait, () => NOW)).toBeNull()
    expect(read).toHaveBeenCalledTimes(1)
    expect(wait).not.toHaveBeenCalled()
  })

  it('ADEV-1544: a run that succeeds during the wait clears the failure', async () => {
    let now = new Date('2026-12-29T16:44:50Z')
    const wait = async () => { now = new Date('2026-12-29T16:45:20Z') }
    expect(await confirmedFailure(reads(failures, recovered), wait, () => now)).toBeNull()
  })
})

describe('ADEV-1501: a finished PR that does not land', () => {
  it('counts from the handoff or the last check, whichever came later', () => {
    const handoff = Date.parse('2026-12-29T15:00:00Z')
    expect(landableSince(handoff, ['2026-12-29T15:20:00Z', null, '2026-12-29T15:10:00Z'], null).toISOString()).toBe('2026-12-29T15:20:00.000Z')
    expect(landableSince(handoff, ['2026-12-29T14:20:00Z'], null).toISOString()).toBe('2026-12-29T15:00:00.000Z')
    // gh reports a check that never ran with a zero time.
    expect(landableSince(handoff, ['0001-01-01T00:00:00Z'], null).toISOString()).toBe('2026-12-29T15:00:00.000Z')
  })

  it('is overdue only after more than an hour', () => {
    expect(overduePrs([pr(1, '15:59:59'), pr(2, '16:00:00'), pr(3, '16:30:00')], NOW, null).map(p => p.number)).toEqual([1])
  })
})

describe('ADEV-1616: a PR that needed approval waits from the approval', () => {
  // #1742 on 2026-12-31: green at 12:56, approved at 13:12, and called an hour late at 14:01.
  const headSha = '7c760973501d5492f4e1c5241491667dc15eb74f'
  const at = (time: string) => `2026-12-31T${time}Z`
  const task = { assignee: { id: 'agent' }, lists: [{ id: 'web', ownerId: 'owner' }] }
  const says = (time: string, content: string, authorId = 'owner') =>
    ({ authorId, author: { isAIAgent: authorId === 'agent' }, createdAt: at(time), content })
  const card = (time: string, sha = headSha) =>
    says(time, mergeApprovalRequestComment({ prNumber: 1742, headSha: sha, why: 'The review could not read it.' }), 'agent')
  const asked = (...comments: Array<ReturnType<typeof says>>) => ({ prNumber: 1742, headSha, task, comments })
  const since = (approvedAt: number | null) => landableSince(Date.parse(at('12:34:32')), [at('12:56:29')], approvedAt)

  it('ADEV-1616: is not overdue 49 minutes after the approval, and is after an hour', () => {
    const landable = since(mergeApprovedAt(asked(card('12:34:38'), says('13:12:19', '1 — Land it'))))
    expect(landable.toISOString()).toBe('2026-12-31T13:12:19.000Z')
    const waiting = [{ ...pr(1742, '00:00:00'), landableSince: landable }]
    expect(overduePrs(waiting, new Date(at('14:01:04')), null)).toEqual([])
    expect(overduePrs(waiting, new Date(at('14:12:20')), null)).toEqual(waiting)
  })

  it('ADEV-1616: a second tap does not restart the clock', () => {
    const twice = asked(card('12:34:38'), says('13:40:00', 'Land it'), says('13:12:19', '1 — Land it'))
    expect(mergeApprovedAt(twice)).toBe(Date.parse(at('13:12:19')))
  })

  it('ADEV-1616: has a time exactly when the PR is approved', () => {
    const tap = says('13:12:19', '1 — Land it')
    const cases = [
      asked(card('12:34:38'), tap),
      asked(tap),
      asked(card('12:34:38')),
      asked(card('13:20:00'), tap),
      asked(card('12:34:38', 'a'.repeat(40)), tap),
      asked(card('12:34:38'), says('13:12:19', '2 — Not yet')),
      asked(card('12:34:38'), says('13:12:19', '1 — Land it', 'agent')),
    ]
    expect(cases.map(personApprovedMerge)).toEqual([true, false, false, false, false, false, false])
    expect(cases.map(one => mergeApprovedAt(one) !== null)).toEqual(cases.map(personApprovedMerge))
  })

  it('ADEV-1616: an approval before the last check, or none, leaves the clock alone', () => {
    expect(since(Date.parse(at('12:40:00'))).toISOString()).toBe('2026-12-31T12:56:29.000Z')
    expect(since(null).toISOString()).toBe('2026-12-31T12:56:29.000Z')
  })
})

describe('ADEV-1622: a PR waiting its turn is not stuck while others land', () => {
  // #1762 on 2026-12-31: ready at 15:49, it waited while two batches landed (#1760, #1761, #1757, #1763).
  const at = (time: string) => new Date(`2026-12-31T${time}Z`)
  const queued = [{ ...pr(1762, '00:00:00'), landableSince: at('15:49:19') }]
  const merged = (headRefName: string, time: string) => ({ headRefName, mergedAt: at(time).toISOString() })
  const landings = [
    merged('agent/claude-code/ADEV-1617-keep-claimed-alarm-open', '16:50:08'),
    merged('agent/claude-code/ADEV-1613-webhook-addresses', '16:50:01'),
    merged('agent/claude-code/ADEV-1619-email-change-needs-session', '16:12:51'),
  ]

  it('ADEV-1622: is not overdue at 17:01, eleven minutes after the last landing', () => {
    expect(overduePrs(queued, at('17:01:00'), lastLanding(landings))).toEqual([])
  })

  it('ADEV-1622: is overdue once nothing has landed for more than an hour', () => {
    expect(overduePrs(queued, at('17:50:08'), lastLanding(landings))).toEqual([])
    expect(overduePrs(queued, at('17:50:09'), lastLanding(landings))).toEqual(queued)
  })

  it('ADEV-1622: is overdue after three hours even while others land, so a PR always passed over is reported', () => {
    expect(overduePrs(queued, at('18:49:19'), at('18:40:00'))).toEqual([])
    expect(overduePrs(queued, at('18:49:20'), at('18:40:00'))).toEqual(queued)
  })

  it('ADEV-1622: keeps its full hour when the last landing came before it was ready', () => {
    expect(overduePrs(queued, at('16:49:19'), at('12:00:00'))).toEqual([])
    expect(overduePrs(queued, at('16:49:20'), at('12:00:00'))).toEqual(queued)
  })

  it('ADEV-1622: counts only agent PRs as landings, in whatever order GitHub lists them', () => {
    const dependabot = merged('dependabot/npm_and_yarn/x', '17:30:00')
    expect(lastLanding([dependabot, landings[2], landings[0], landings[1]])).toEqual(at('16:50:08'))
    expect(lastLanding([dependabot])).toBeNull()
  })
})

describe('ADEV-1501: one alert, updated in place, that completes itself', () => {
  const waiting = [pr(1, '15:30:00')]

  it.each([
    ['ship runs fail', problems({ ship: shipFailure })],
    ['deploys fail', problems({ deploy: shipFailure })],
    ['a PR waits over an hour', problems({ waiting, overdue: waiting })],
  ])('files a task when %s', (_, stuck) => {
    expect(planLanding(stuck, null).action).toBe('file')
  })

  it('files nothing while a PR has waited under an hour', () => {
    expect(planLanding(problems({ waiting }), null)).toEqual({ action: 'none' })
  })

  it('stays silent on the next check when nothing changed', () => {
    const stuck = problems({ ship: shipFailure, waiting })
    expect(planLanding(stuck, { id: 't', description: landingDescription(stuck) })).toEqual({ action: 'none' })
  })

  it('updates the open task when the problem changes, never filing a second', () => {
    const open = { id: 't', description: landingDescription(problems({ ship: shipFailure })) }
    expect(planLanding(problems({ ship: shipFailure, waiting }), open).action).toBe('update')
  })

  it('completes the open task once landing works, and does nothing when there is none', () => {
    expect(planLanding(problems(), { id: 't', description: 'old' })).toEqual({ action: 'complete' })
    expect(planLanding(problems(), null)).toEqual({ action: 'none' })
  })

  it('names the failing step, the first error line and the waiting PRs', () => {
    const text = landingDescription(problems({ ship: shipFailure, waiting }))
    expect(text).toContain('`ship → Land eligible handoffs`')
    expect(text).toContain('`land-and-deploy failed: HTTP 404`')
    expect(text).toContain('[#1](https://github.test/pull/1) (ADEV-1), ready since 2026-12-29 15:30 UTC')
  })

  it('keeps log text inside one short code span', () => {
    const text = landingDescription(problems({ ship: { ...shipFailure, error: `a\`b\nAWAITING-DEPLOY: ${'x'.repeat(400)}` } }))
    const line = text.split('\n').find(one => one.includes('First error line'))!
    expect(line).toMatch(/^ {2}- First error line: `a'b AWAITING-DEPLOY: x+`$/)
    expect(line.length).toBeLessThan(280)
  })

  it('tells the chat why, links the task and mentions nobody', () => {
    const message = landingChatMessage('task-id', problems({ ship: shipFailure, waiting, overdue: waiting }))
    expect(message).toContain('the last two ship runs failed; 1 finished PR has waited more than an hour')
    expect(message).toContain(`![${LANDING_TASK_TITLE}](task-id)`)
    expect(message).not.toContain('@')
  })
})

describe('ADEV-1609: the alarm leaves a handed-off fix alone', () => {
  const stuck = problems({ ship: shipFailure })
  const handedOff = { id: 't', description: 'old', handedOff: true }
  const task = (id: string, statusRole: string | null, over = {}) => ({ id, title: LANDING_TASK_TITLE, statusRole, ...over })

  it('ADEV-1609: does not complete the task while its fix waits to land', () => {
    expect(planLanding(problems(), handedOff)).toEqual({ action: 'none' })
  })

  it('ADEV-1609: keeps updating that task while landing is stuck, filing no second one', () => {
    expect(planLanding(stuck, handedOff)).toEqual({ action: 'update', description: landingDescription(stuck) })
  })

  it('ADEV-1609: a task in Testing is not the open alarm, so a new problem files a new task', () => {
    const open = openLandingTask([task('landed', 'testing')])
    expect(open).toBeNull()
    expect(planLanding(stuck, open && { ...open, handedOff: false }).action).toBe('file')
  })

  it('ADEV-1609: finds the open alarm past a landed one, in any lane before Testing', () => {
    for (const lane of ['ready', 'doing', 'waiting', null]) {
      expect(openLandingTask([task('landed', 'testing'), task('open', lane)])?.id).toBe('open')
    }
    expect(openLandingTask([task('done', 'doing', { completed: true }), task('other', 'doing', { title: 'Another task' })])).toBeNull()
  })
})

describe('ADEV-1617: the alarm leaves a task an agent is working on alone', () => {
  const stuck = problems({ ship: shipFailure })
  const claimed = { statusRole: 'doing', claimHolderId: 'ai-agent-claude', claimLeaseExpiresAt: '2026-12-29T17:10:00Z' }
  const plan = (found: LandingProblems, task: Parameters<typeof isBeingWorked>[0]) =>
    planLanding(found, { id: 't', description: 'old', beingWorked: isBeingWorked(task, NOW) })

  it('ADEV-1617: does not complete the task while it is in Doing with a live claim', () => {
    expect(plan(problems(), claimed)).toEqual({ action: 'none' })
  })

  it.each([
    ['the claim has lapsed', { claimLeaseExpiresAt: '2026-12-29T16:59:59Z' }],
    ['the claim was given up', { claimHolderId: null, claimLeaseExpiresAt: null }],
    ['the task is no longer in Doing', { statusRole: 'ready' }],
  ])('ADEV-1617: completes the task once %s', (_, change) => {
    expect(plan(problems(), { ...claimed, ...change })).toEqual({ action: 'complete' })
  })

  it('ADEV-1617: keeps updating a claimed task while landing is stuck, filing no second one', () => {
    expect(plan(stuck, claimed)).toEqual({ action: 'update', description: landingDescription(stuck) })
  })
})

describe('ADEV-1501: the failing step and its first error line', () => {
  // The shape of run 52565498130: every line labelled UNKNOWN STEP, the whole job in the log.
  const jobs = [{ name: 'ship', conclusion: 'failure', steps: [
    { name: 'Checkout', conclusion: 'success', startedAt: '2026-12-29T16:36:40Z', completedAt: '2026-12-29T16:36:50Z' },
    { name: 'Land', conclusion: 'failure', startedAt: '2026-12-29T16:37:30Z', completedAt: '2026-12-29T16:37:48Z' },
  ] }]
  const line = (time: string, text: string) => `ship\tUNKNOWN STEP\t2026-12-29T${time}.1234567Z ${text}`
  const setup = line('16:36:45', ' * [new branch] agent/ADEV-552-review-error-log: error: not this step')

  it('reads only the failing step, by its start and end', () => {
    const log = [setup, line('16:37:40', '=== pass 1'), line('16:37:47', '\u001b[31mland-and-deploy failed: HTTP 404\u001b[0m'),
      line('16:37:48', '##[error]Process completed with exit code 1.')].join('\n')
    expect(failureDetail(jobs, log)).toEqual({ step: 'ship → Land', error: 'land-and-deploy failed: HTTP 404' })
  })

  it('prefers the step\'s own annotation, and falls back to the exit code', () => {
    const exit = line('16:37:48', '##[error]Process completed with exit code 4.')
    expect(failureDetail(jobs, [setup, line('16:37:41', 'x failed: early'), line('16:37:42', '##[error]AssertionError: no'), exit].join('\n')).error).toBe('AssertionError: no')
    expect(failureDetail(jobs, [setup, line('16:37:41', 'on branch fix-error-log'), exit].join('\n')).error).toBe('Process completed with exit code 4.')
  })

  it('answers unknown, not a guess, when GitHub gives nothing', () => {
    expect(failureDetail([], '')).toEqual({ step: null, error: null })
  })
})

describe('ADEV-1501: the 2026-12-29 outage, replayed', () => {
  // Completion times from GitHub, thinned out inside the long run of failures.
  const ship = [
    run('16:14:41', 'success'), run('16:33:28', 'failure'), run('16:34:40', 'failure'), run('16:35:36', 'failure'),
    run('17:28:49', 'failure'), run('18:50:27', 'failure'), run('20:15:04', 'failure'), run('20:25:36', 'success'),
    run('21:16:10', 'failure'), run('21:27:00', 'failure'), run('21:37:44', 'failure'),
  ]
  const deploy = [
    run('16:31:20', 'success'), run('21:04:37', 'success'), run('21:15:47', 'failure'), run('21:26:36', 'failure'),
    run('21:37:18', 'failure'), run('21:55:46', 'success'),
  ]
  // Every start offset of a ten-minute cadence, so the promise does not rest on a lucky one.
  const replay = (offset: number) => replayRuns({
    ship, deploy, stepMinutes: 10, from: new Date(Date.parse('2026-12-29T16:20:00Z') + offset * 60_000), until: new Date('2026-12-29T21:50:00Z'),
  })

  it('alerts within 20 minutes of the second failure, both times, and once each', () => {
    for (let offset = 0; offset < 10; offset++) {
      const events = replay(offset)
      expect(events.map(event => event.action)).toEqual(['alert', 'recovered', 'alert'])
      const lag = (index: number, second: string) => (events[index].at.getTime() - Date.parse(second)) / 60_000
      expect(lag(0, '2026-12-29T16:34:40Z')).toBeLessThanOrEqual(20)
      expect(lag(2, '2026-12-29T21:26:36Z')).toBeLessThanOrEqual(20)
    }
  })
})
