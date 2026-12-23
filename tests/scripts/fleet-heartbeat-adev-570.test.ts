/**
 * ADEV-570: a worker machine that stops claiming work turns one task red, and that task
 * completes itself once the worker claims again. Idle is not stalled.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  FLEET_WORKERS,
  STALL_HOURS,
  findOpenStallTask,
  lastClaimAt,
  oldestEligibleReady,
  openStallTask,
  planWorker,
  stallTaskFields,
  stallTitle,
} from '../../scripts/lib/fleet-heartbeat'

const NOW = new Date('2026-12-06T18:00:00Z')
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString()
const MAC = FLEET_WORKERS.find(w => w.board === 'ios')!

const ready = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  title: 'A fix',
  statusRole: 'ready',
  completed: false,
  assigneeId: null,
  updatedAt: hoursAgo(8),
  ...over,
})

describe('ADEV-570 fleet heartbeat', () => {
  beforeAll(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })
  afterAll(() => {
    vi.useRealTimers()
  })

  it('ADEV-570: names one worker per board: cloud, the second Mac and the Windows PC', () => {
    expect(FLEET_WORKERS.map(w => w.board)).toEqual(['web', 'ios', 'windows'])
    expect(new Set(FLEET_WORKERS.map(w => stallTitle(w))).size).toBe(3)
    expect(STALL_HOURS).toBe(6)
  })

  it('ADEV-570: eligible Ready work is Ready, due, and unassigned or an agent\'s', () => {
    const tasks = [
      ready({ id: 'person', assigneeId: 'u1', assignee: { isAIAgent: false }, updatedAt: hoursAgo(20) }),
      ready({ id: 'future', dueDateTime: hoursAgo(-5), updatedAt: hoursAgo(19) }),
      ready({ id: 'doing', statusRole: 'doing', updatedAt: hoursAgo(18) }),
      ready({ id: 'agent', assigneeId: 'ai-agent-claude', updatedAt: hoursAgo(9) }),
      ready({ id: 'open', updatedAt: hoursAgo(7) }),
    ]
    expect(oldestEligibleReady(tasks, NOW)?.id).toBe('agent')
    expect(oldestEligibleReady([tasks[0], tasks[1], tasks[2]], NOW)).toBeNull()
  })

  it('ADEV-570: the last claim is the newest claim heartbeat, from the roster or a Doing task', () => {
    const at = lastClaimAt({
      roster: { agents: [{ lastHeartbeatAt: hoursAgo(10), lastQueueCheckAt: hoursAgo(0) }, { lastHeartbeatAt: null }] },
      tasks: [ready({ statusRole: 'doing', claimHeartbeatAt: hoursAgo(3) }), ready({ claimHeartbeatAt: hoursAgo(1) })],
    })
    // A queue check is not a claim, and a Ready task's stale heartbeat is not this worker's.
    expect(at?.toISOString()).toBe(hoursAgo(3))
    expect(lastClaimAt({ roster: { agents: [] }, tasks: [] })).toBeNull()
  })

  it('ADEV-570: Ready work waiting past six hours with no claim since files one task', () => {
    const plan = planWorker({ worker: MAC, tasks: [ready()], roster: { agents: [{ lastHeartbeatAt: hoursAgo(30) }] }, open: null, now: NOW })
    expect(plan.action).toBe('file')
  })

  it('ADEV-570: an open stall task is updated, never filed twice', () => {
    const open = { id: 's1', title: stallTitle(MAC), completed: false, createdAt: hoursAgo(2) }
    const plan = planWorker({ worker: MAC, tasks: [ready()], roster: { agents: [{ lastHeartbeatAt: hoursAgo(30) }] }, open, now: NOW })
    expect(plan.action).toBe('update')
  })

  it('ADEV-570: idle is not stalled — no eligible Ready work files nothing', () => {
    const plan = planWorker({ worker: MAC, tasks: [], roster: { agents: [] }, open: null, now: NOW })
    expect(plan).toMatchObject({ action: 'none' })
  })

  it('ADEV-570: Ready work younger than six hours files nothing', () => {
    const plan = planWorker({ worker: MAC, tasks: [ready({ updatedAt: hoursAgo(5) })], roster: { agents: [] }, open: null, now: NOW })
    expect(plan.action).toBe('none')
  })

  it('ADEV-570: a task that came due recently has waited only since its due date', () => {
    const task = ready({ updatedAt: hoursAgo(8), dueDateTime: hoursAgo(0.1) })
    const plan = planWorker({ worker: MAC, tasks: [task], roster: { agents: [] }, open: null, now: NOW })
    expect(plan.action).toBe('none')
  })

  it('ADEV-570: only a recent queue check says the loop is running', () => {
    const base = {
      worker: MAC,
      lastClaim: new Date(hoursAgo(30)),
      oldestReady: { identifier: 'ADEV-1', title: 'A fix', since: new Date(hoursAgo(8)) },
      eligibleCount: 1,
      now: NOW,
      runUrl: 'u',
    }
    expect(stallTaskFields({ ...base, lastQueueCheck: new Date(hoursAgo(29)) }).description).toContain('probably not running')
    expect(stallTaskFields({ ...base, lastQueueCheck: new Date(hoursAgo(0.2)) }).description).toContain('not claiming')
  })

  it('ADEV-570: a worker that claimed within six hours is busy, not stalled', () => {
    const plan = planWorker({ worker: MAC, tasks: [ready()], roster: { agents: [{ lastHeartbeatAt: hoursAgo(2) }] }, open: null, now: NOW })
    expect(plan.action).toBe('none')
  })

  it('ADEV-570: a claim after the stall task was filed completes it', () => {
    const open = { id: 's1', title: stallTitle(MAC), completed: false, createdAt: hoursAgo(4) }
    const plan = planWorker({ worker: MAC, tasks: [ready()], roster: { agents: [{ lastHeartbeatAt: hoursAgo(1) }] }, open, now: NOW })
    expect(plan.action).toBe('complete')
    // Still stalled (the last claim predates the task): keep it open.
    const stale = planWorker({ worker: MAC, tasks: [], roster: { agents: [{ lastHeartbeatAt: hoursAgo(30) }] }, open, now: NOW })
    expect(stale.action).toBe('none')
  })

  it('ADEV-1166: work the loop is not allowed to take is not waiting work', () => {
    const WINDOWS = FLEET_WORKERS.find(w => w.board === 'windows')!
    const roster = { agents: [{ lastHeartbeatAt: hoursAgo(10) }] }
    const withheld = ready({ id: 'interactive', description: 'Do it.\nNEEDS: interactive', updatedAt: hoursAgo(30) })
    expect(planWorker({ worker: WINDOWS, tasks: [withheld], roster, open: null, now: NOW })).toMatchObject({ action: 'none' })
    const ordinary = ready({ id: 'plain', description: 'No needs here', updatedAt: hoursAgo(30) })
    expect(planWorker({ worker: WINDOWS, tasks: [withheld, ordinary], roster, open: null, now: NOW }).action).toBe('file')
    // A need the worker has is not withheld.
    const windowsTask = ready({ id: 'win', description: 'NEEDS: windows', updatedAt: hoursAgo(30) })
    expect(planWorker({ worker: WINDOWS, tasks: [windowsTask], roster, open: null, now: NOW }).action).toBe('file')
  })

  it('ADEV-1166: a stall task on the worker\'s own board is found, updated and completed', () => {
    const roster = { agents: [{ lastHeartbeatAt: hoursAgo(30) }] }
    const open = { id: 's1', title: stallTitle(MAC), completed: false, createdAt: hoursAgo(2) }
    const homeTasks: Array<{ id: string; title: string; completed: boolean }> = []
    const own = [open, ready()]
    const found = findOpenStallTask(homeTasks, own, MAC)
    expect(found?.id).toBe('s1')
    expect(planWorker({ worker: MAC, tasks: own, roster, open: found, now: NOW }).action).toBe('update')
    const back = planWorker({ worker: MAC, tasks: own, roster: { agents: [{ lastHeartbeatAt: hoursAgo(1) }] }, open: found, now: NOW })
    expect(back.action).toBe('complete')
  })

  it('ADEV-570: finds only an open task for this machine', () => {
    const tasks = [
      { id: 'a', title: stallTitle(MAC), completed: true },
      { id: 'b', title: stallTitle(FLEET_WORKERS[0]), completed: false },
      { id: 'c', title: stallTitle(MAC), completed: false },
    ]
    expect(openStallTask(tasks, MAC)?.id).toBe('c')
  })

  it('ADEV-570: the task names the machine, the last-seen time and the likely fix', () => {
    const fields = stallTaskFields({
      worker: MAC,
      lastClaim: new Date(hoursAgo(30)),
      lastQueueCheck: null,
      oldestReady: { identifier: 'ADEV-1', title: 'A fix', since: new Date(hoursAgo(8)) },
      eligibleCount: 2,
      now: NOW,
      runUrl: 'https://example.test/run/1',
    })
    expect(fields.title).toBe(stallTitle(MAC))
    expect(fields.description).toContain(MAC.machine)
    expect(fields.description).toContain(hoursAgo(30).slice(0, 16).replace('T', ' '))
    expect(fields.description).toContain(MAC.fix[0])
    expect(fields.description).toContain('ADEV-1')
    expect(fields.description).toContain('never')
  })
})
