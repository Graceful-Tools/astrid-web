import { Prisma, type PrismaClient } from '@prisma/client'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import '@/tests/support/install-repeating-core'
import { cleanupPrefix, connectBothClients, runPrefix } from './support/db'

/**
 * ADEV-1773: repeating tasks, estimates, costs, experiments and the small task helpers, on real rows.
 * Written against the Prisma 7 code and passed there first, so it says what must not change. It seeds
 * and reads back with Prisma 7 whichever client the code under test uses.
 */
const enqueueJob = vi.hoisted(() => vi.fn(async () => 'queued'))
vi.mock('@/lib/jobs/queue', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/jobs/queue')>()),
  enqueueJob,
}))
vi.mock('@/lib/goal-signals', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/goal-signals')>()),
  canUseGoalSignals: vi.fn(async () => true),
}))
vi.mock('@/services/goal-action.service', () => ({ actOnGoalSignal: vi.fn(async () => undefined) }))
vi.mock('node:dns/promises', () => ({ lookup: vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]) }))

const prefix = runPrefix('estimates-results')
const HOUR = 3_600_000
const DAY = 24 * HOUR
const GOALS = {
  goals: [{ id: 'g1', statement: 'Convert more', metric: { direction: 'up', unit: '%' } }],
  guardrails: [{ id: 'r1', statement: 'p95 under 400ms', kind: 'stated' }],
}

let prisma: PrismaClient
let ownerId: string
let projectId: string
let listId: string

const person = (name: string, extra: Partial<Prisma.UserCreateInput> = {}) =>
  prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test`, name, ...extra }) })
const newTask = (extra: Partial<Prisma.TaskCreateInput> = {}) =>
  prisma.task.create({ data: buildTaskCreate(ownerId, listId, { title: `${prefix} task`, ...extra }) })
const newProject = async (policy?: Prisma.InputJsonValue) => {
  const project = await prisma.project.create({
    data: {
      name: `${prefix} project`, color: DEFAULT_LIST_COLOR, ownerId, goalsAndGuardrails: GOALS,
      ...(policy ? { orchestrationPolicy: policy } : {}),
    },
  })
  const list = await prisma.taskList.create({ data: buildListCreate(ownerId, { project: { connect: { id: project.id } } }) })
  return { projectId: project.id, listId: list.id }
}

beforeAll(async () => {
  ;({ prisma } = await connectBothClients())
  ownerId = (await person('owner')).id
  ;({ projectId, listId } = await newProject())
}, 60_000)

beforeEach(() => {
  enqueueJob.mockClear()
})

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('repeating tasks (ADEV-1773)', () => {
  const DUE = new Date('2026-03-10T12:00:00.000Z')
  const weekly = { type: 'custom', unit: 'weeks', interval: 1, endCondition: 'never', weekdays: ['tuesday'] }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(DUE)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('roll forward: the next date, a fresh start, and the lane the caller names', async () => {
    const { handleRepeatingTaskCompletion, applyRepeatingTaskRollForward } = await import('@/lib/repeating-task-handler')
    const task = await newTask({
      repeating: 'custom', repeatingData: weekly, repeatFrom: 'DUE_DATE', dueDateTime: DUE, occurrenceCount: 2,
      completed: true, reminderSent: true, attentionReason: 'stuck', attentionAt: DUE, statusRole: 'doing',
    })
    const next = await handleRepeatingTaskCompletion(task.id, false, true, undefined, 'UTC')
    expect(next).toEqual({
      shouldRollForward: true, shouldTerminate: false, nextDueDate: new Date('2026-03-17T12:00:00.000Z'), newOccurrenceCount: 3,
    })

    vi.setSystemTime(DUE.getTime() + HOUR)
    await applyRepeatingTaskRollForward(task.id, next!, 'ready')
    const row = await prisma.task.findUniqueOrThrow({ where: { id: task.id } })
    expect(row).toMatchObject({
      completed: false, dueDateTime: new Date('2026-03-17T12:00:00.000Z'), occurrenceCount: 3, reminderSent: false,
      attentionReason: null, attentionAt: null, statusRole: 'ready', repeating: 'custom', repeatingData: weekly,
    })
    // `@updatedAt`: delta sync finds the rolled task by it.
    expect(row.updatedAt.getTime()).toBeGreaterThan(task.updatedAt.getTime())
  })

  it('leave the lane alone when the caller names none', async () => {
    const { applyRepeatingTaskRollForward } = await import('@/lib/repeating-task-handler')
    const task = await newTask({ repeating: 'daily', dueDateTime: DUE, statusRole: 'doing' })
    await applyRepeatingTaskRollForward(task.id, {
      shouldRollForward: true, shouldTerminate: false, nextDueDate: new Date(DUE.getTime() + DAY), newOccurrenceCount: 1,
    })
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).statusRole).toBe('doing')
  })

  it('end a finished series with SQL NULL, not a stored JSON null', async () => {
    const { applyRepeatingTaskRollForward } = await import('@/lib/repeating-task-handler')
    const task = await newTask({ repeating: 'custom', repeatingData: weekly, dueDateTime: DUE })
    await applyRepeatingTaskRollForward(task.id, { shouldRollForward: false, shouldTerminate: true, nextDueDate: null, newOccurrenceCount: 4 })
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ repeating: 'never', occurrenceCount: 4, dueDateTime: DUE })
    expect(await prisma.task.count({ where: { id: task.id, repeatingData: { equals: Prisma.DbNull } } })).toBe(1)
  })

  it('answer nothing for a task that does not repeat or does not exist, and refuse to roll a missing one', async () => {
    const { handleRepeatingTaskCompletion, applyRepeatingTaskRollForward } = await import('@/lib/repeating-task-handler')
    expect(await handleRepeatingTaskCompletion((await newTask()).id, false, true)).toBeNull()
    expect(await handleRepeatingTaskCompletion('no-such-task', false, true)).toBeNull()
    const forward = { shouldRollForward: true, shouldTerminate: false, nextDueDate: DUE, newOccurrenceCount: 1 }
    await expect(applyRepeatingTaskRollForward('no-such-task', forward)).rejects.toThrow()
    await expect(applyRepeatingTaskRollForward('no-such-task', { ...forward, shouldTerminate: true })).rejects.toThrow()
  })
})

describe('task costs (ADEV-1773)', () => {
  const report = (taskId: string, extra: Record<string, unknown> = {}) => ({
    taskId, provider: 'anthropic', model: 'a-model', inputTokens: 10, outputTokens: 5, costMicrocents: 300, ...extra,
  })

  it('are written, summed with corrections, and zero for a task with none', async () => {
    const { recordTaskCost, getTaskActualCostMicrocents } = await import('@/lib/task-cost-events')
    const task = await newTask()
    expect(await getTaskActualCostMicrocents(task.id)).toBe(0)

    const first = await recordTaskCost(report(task.id, { cacheReadTokens: 7 }))
    const [row] = await prisma.taskCostEvent.findMany({ where: { taskId: task.id } })
    expect(first).toEqual({ ok: true, duplicate: false, event: row })
    expect(row).toMatchObject({ aiAgentId: null, cacheReadTokens: 7, cacheWriteTokens: 0, externalId: null, costMicrocents: 300 })

    await recordTaskCost(report(task.id, { costMicrocents: -100 }))
    const total = await getTaskActualCostMicrocents(task.id)
    expect(total).toBe(200)
    expect(typeof total).toBe('number')
  })

  it('count a retried report once, per task', async () => {
    const { recordTaskCost } = await import('@/lib/task-cost-events')
    const [task, other] = [await newTask(), await newTask()]
    const first = await recordTaskCost(report(task.id, { externalId: 'run-1' }))
    const again = await recordTaskCost(report(task.id, { externalId: 'run-1', costMicrocents: 999 }))
    expect(again).toEqual({ ...first, duplicate: true })
    expect(await recordTaskCost(report(other.id, { externalId: 'run-1' }))).toMatchObject({ ok: true, duplicate: false })
    expect(await prisma.taskCostEvent.count({ where: { taskId: task.id } })).toBe(1)
    await expect(recordTaskCost(report('no-such-task', { externalId: 'run-1' }))).rejects.toThrow()
  })
})

describe('task estimates (ADEV-1773)', () => {
  const impact = { goalImpacts: [{ goalId: 'g1', delta: 5, low: 2, high: 8 }], risk: { level: 'low', factors: [] } }

  it("store a person's estimate and answer it, with a cost past what an Int holds", async () => {
    const { recordHumanEstimate, getTaskEstimates } = await import('@/services/task-estimate.service')
    const task = await newTask()
    const saved = await recordHumanEstimate(task.id, ownerId, {
      ...impact, costMicrocents: 5_000_000_000, effortHours: 1.5, reach: { count: 40, unit: 'people', period: 'week' }, rationale: 'Seen before',
    })
    const row = await prisma.taskEstimate.findFirstOrThrow({ where: { taskId: task.id } })
    expect(row).toMatchObject({ projectId, source: 'human', requestedById: ownerId, costMicrocents: 5_000_000_000n, effortHours: 1.5, rationale: 'Seen before' })
    expect(saved).toMatchObject({
      ok: true,
      value: {
        id: row.id, taskId: task.id, projectId, source: 'human', costMicrocents: 5_000_000_000, effortHours: 1.5,
        createdAt: row.createdAt.toISOString(), rough: false, label: null, labelReasons: null,
        goalImpacts: row.goalImpacts, guardrailImpacts: [], risk: row.risk, reach: row.reach,
      },
    })
    // The task's own column is an Int, so it holds the most an Int can.
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ costEstimateMicrocents: 2_147_483_647, costEstimateSource: 'human' })

    const read = await getTaskEstimates(task.id)
    expect(read.ok && read.value.latest).toEqual(saved.ok && saved.value)
    expect(JSON.parse(JSON.stringify(read))).toEqual(read)
  })

  it('leave what was not estimated as SQL NULL', async () => {
    const { recordHumanEstimate } = await import('@/services/task-estimate.service')
    const task = await newTask()
    expect(await recordHumanEstimate(task.id, ownerId, impact)).toMatchObject({ ok: true, value: { costMicrocents: null, effortHours: null, reach: null } })
    expect(await prisma.taskEstimate.count({
      where: { taskId: task.id, costMicrocents: null, reach: { equals: Prisma.DbNull }, labelReasons: { equals: Prisma.DbNull }, sortKey: { equals: Prisma.DbNull } },
    })).toBe(1)
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).costEstimateMicrocents).toBeNull()
  })

  it('give the newest first, at most 20, for one project when asked', async () => {
    const { getTaskEstimates } = await import('@/services/task-estimate.service')
    const task = await newTask()
    const other = await newProject()
    const at = Date.now() - DAY
    const row = (i: number, project: string) => ({
      taskId: task.id, projectId: project, source: `service:${i}`, contractVersion: 'v1', requestedById: ownerId, inputsDigest: 'd',
      goalImpacts: [], guardrailImpacts: [], risk: { level: 'low' }, confidence: 'low', createdAt: new Date(at + i * 1000),
    })
    await prisma.taskEstimate.createMany({ data: [...Array.from({ length: 22 }, (_, i) => row(i, projectId)), row(50, other.projectId)] })
    const all = await getTaskEstimates(task.id)
    expect(all.ok && all.value.history.map(e => e.source)).toEqual(['service:50', ...Array.from({ length: 19 }, (_, i) => `service:${21 - i}`)])
    const one = await getTaskEstimates(task.id, other.projectId)
    expect(one.ok && one.value.history.map(e => e.source)).toEqual(['service:50'])
    expect(await getTaskEstimates('no-such-task')).toMatchObject({ ok: false, status: 404 })
  })

  it('are labelled when written, under the list’s override of the project’s policy', async () => {
    const { recordHumanEstimate } = await import('@/services/task-estimate.service')
    const scoped = await newProject({ tradeoff: {} })
    const labelled = async () => {
      const task = await prisma.task.create({ data: buildTaskCreate(ownerId, scoped.listId, { title: `${prefix} labelled` }) })
      const saved = await recordHumanEstimate(task.id, ownerId, {
        ...impact, confidence: 'high', guardrailImpacts: [{ guardrailId: 'r1', delta: 0, low: 0, high: 0, breachProbability: 0.01 }],
      })
      const row = await prisma.taskEstimate.findFirstOrThrow({ where: { taskId: task.id } })
      expect(saved).toMatchObject({ ok: true, value: { label: row.label, labelReasons: row.labelReasons } })
      return row
    }
    const plain = await labelled()
    expect(plain).toMatchObject({ label: 'do-now', policyDigest: expect.stringMatching(/^[0-9a-f]{40}$/) })
    expect(Array.isArray(plain.sortKey)).toBe(true)

    await prisma.taskList.update({ where: { id: scoped.listId }, data: { orchestrationPolicy: { tradeoff: { risk: { reviewAt: 'low' } } } } })
    expect(await labelled()).toMatchObject({ label: 'needs-review', labelReasons: [{ code: 'riskAtReview', level: 'low', threshold: 'low' }] })
  })
})

describe('re-labelling after a policy change (ADEV-1773)', () => {
  const estimate = (taskId: string, project: string, createdAt: Date, extra: object = {}) => ({
    taskId, projectId: project, source: 'human', contractVersion: 'human/v1', requestedById: ownerId, inputsDigest: 'd', createdAt,
    goalImpacts: [{ goalId: 'g1', delta: 5, low: 2, high: 8 }],
    guardrailImpacts: [{ guardrailId: 'r1', delta: 0, low: 0, high: 0, breachProbability: 0.01 }],
    risk: { level: 'low', factors: [] }, confidence: 'high', ...extra,
  })

  it('takes only the latest estimate of each task, and only the named list', async () => {
    const { runTradeoffReevaluationJob } = await import('@/services/tradeoff-evaluation.service')
    const scoped = await newProject({ tradeoff: {} })
    const second = await prisma.taskList.create({ data: buildListCreate(ownerId, { project: { connect: { id: scoped.projectId } } }) })
    const [here, there] = await Promise.all([scoped.listId, second.id].map(id =>
      prisma.task.create({ data: buildTaskCreate(ownerId, id, { title: `${prefix} walk` }) })))
    const now = Date.now()
    await prisma.taskEstimate.createMany({
      data: [
        estimate(here.id, scoped.projectId, new Date(now - 2 * HOUR), { rationale: 'old' }),
        estimate(here.id, scoped.projectId, new Date(now - HOUR), { rationale: 'new' }),
        estimate(there.id, scoped.projectId, new Date(now - HOUR), { rationale: 'there' }),
      ],
    })
    const labels = async () => Object.fromEntries((await prisma.taskEstimate.findMany({ where: { projectId: scoped.projectId } })).map(r => [r.rationale, r.label]))

    await runTradeoffReevaluationJob({ projectId: scoped.projectId, listId: scoped.listId, afterTaskId: null })
    expect(await labels()).toEqual({ old: null, new: 'do-now', there: null })
    await runTradeoffReevaluationJob({ projectId: scoped.projectId, listId: null, afterTaskId: null })
    expect(await labels()).toEqual({ old: null, new: 'do-now', there: 'do-now' })

    // The policy is taken away: the labels go, as SQL NULL.
    await prisma.project.update({ where: { id: scoped.projectId }, data: { orchestrationPolicy: Prisma.DbNull } })
    await runTradeoffReevaluationJob({ projectId: scoped.projectId, listId: null, afterTaskId: null })
    expect(await labels()).toEqual({ old: null, new: null, there: null })
    expect(await prisma.taskEstimate.count({ where: { projectId: scoped.projectId, sortKey: { equals: Prisma.DbNull } } })).toBe(3)
    expect(enqueueJob).not.toHaveBeenCalled()
  })

  it('walks a long project in pages, and reaches every task once', async () => {
    const { runTradeoffReevaluationJob, REEVALUATE_PAGE_SIZE } = await import('@/services/tradeoff-evaluation.service')
    const scoped = await newProject({ tradeoff: {} })
    const ids = Array.from({ length: REEVALUATE_PAGE_SIZE + 3 }, (_, i) => `${prefix}-walk-${String(i).padStart(3, '0')}`)
    await prisma.task.createMany({ data: ids.map(id => ({ id, title: `${prefix} page`, creatorId: ownerId })) })
    const now = Date.now()
    await prisma.taskEstimate.createMany({
      data: ids.flatMap(id => [estimate(id, scoped.projectId, new Date(now - 2 * HOUR)), estimate(id, scoped.projectId, new Date(now - HOUR))]),
    })

    await runTradeoffReevaluationJob({ projectId: scoped.projectId, listId: null, afterTaskId: null })
    const next = { projectId: scoped.projectId, listId: null, afterTaskId: ids[REEVALUATE_PAGE_SIZE - 1] }
    expect(enqueueJob.mock.calls).toEqual([['tradeoff-reevaluate', next]])
    await runTradeoffReevaluationJob(next)
    expect(enqueueJob).toHaveBeenCalledTimes(1)
    const done = await prisma.taskEstimate.findMany({ where: { projectId: scoped.projectId, label: { not: null } }, orderBy: { taskId: 'asc' } })
    expect(done.map(row => row.taskId)).toEqual(ids)
  })
})

describe('experiments and Pending results (ADEV-1773)', () => {
  let connectorId: string
  const answer = (entry: Record<string, unknown>) => (async () => new Response(
    JSON.stringify({ experiments: [{ key: 'exp-1', at: new Date(Date.now() - 60_000).toISOString(), state: 'concluded', ...entry }] }),
    { status: 200 },
  )) as unknown as typeof fetch
  const linkOf = (taskId: string, extra: object = {}) =>
    prisma.taskExperiment.create({ data: { taskId, projectId, kind: 'experiment', connectorId, externalKey: 'exp-1', state: 'running', ...extra } })

  beforeAll(async () => {
    vi.stubEnv('ASTRID_SIGNAL_SERVICES', JSON.stringify([{ key: 'exp', kind: 'experiment', name: 'Exp', baseUrl: 'https://exp.example.com', secretEnv: 'EXP_KEY' }]))
    vi.stubEnv('EXP_KEY', 'k')
    connectorId = (await prisma.projectConnector.create({
      data: { projectId, kind: 'experiment', serviceKey: 'exp', name: 'Exp', createdById: ownerId },
    })).id
  })
  afterAll(() => vi.unstubAllEnvs())

  it('are linked, listed oldest first, and unlinked only from their own task', async () => {
    const { linkTaskExperiment, getTaskExperiments, unlinkTaskExperiment } = await import('@/services/task-experiment.service')
    const task = await newTask()
    const experiment = await linkTaskExperiment(task.id, { kind: 'experiment', connectorId, externalKey: 'exp-1', url: 'https://exp.example.com/1' })
    const verification = await linkTaskExperiment(task.id, { kind: 'verification', days: 7 })
    expect(experiment).toMatchObject({ ok: true, value: { state: 'pending', verdict: null, recommendation: null, fetchedAt: null, stale: true } })
    expect(verification).toMatchObject({ ok: true, value: { state: 'running', stale: false } })
    const list = await getTaskExperiments(task.id)
    expect(list).toEqual({ ok: true, value: { inResultsColumn: false, experiments: [experiment, verification].map(r => r.ok && r.value) } })
    expect(await linkTaskExperiment(task.id, { kind: 'experiment', connectorId: 'other', externalKey: 'e' })).toMatchObject({ ok: false, status: 404 })

    const id = experiment.ok ? experiment.value.id : ''
    expect(await unlinkTaskExperiment((await newTask()).id, id)).toMatchObject({ ok: false, status: 404 })
    expect(await unlinkTaskExperiment(task.id, id)).toEqual({ ok: true, value: { deleted: true } })
    expect(await prisma.taskExperiment.count({ where: { taskId: task.id } })).toBe(1)
  })

  it('stop at ten links a task', async () => {
    const { linkTaskExperiment, EXPERIMENTS_PER_TASK_MAX } = await import('@/services/task-experiment.service')
    const task = await newTask()
    for (let i = 0; i < EXPERIMENTS_PER_TASK_MAX; i++) await linkOf(task.id, { state: 'stopped' })
    expect(await linkTaskExperiment(task.id, { kind: 'verification', days: 7 })).toMatchObject({ ok: false, status: 400 })
  })

  it('save what the service says and report it once on the task', async () => {
    const { refreshTaskExperiments } = await import('@/services/task-experiment.service')
    const task = await newTask({ statusRole: 'doing' })
    const link = await linkOf(task.id, { recommendation: { action: 'continue', reason: '' }, lastError: 'was down' })
    const startedAt = new Date(Date.now() - DAY).toISOString()
    const refresh = () => refreshTaskExperiments(task.id, {
      fetchImpl: answer({ verdict: 'improving', startedAt, metrics: [{ metricKey: 'conv', control: 6, treatment: 6.4 }] }),
    })
    expect(await refresh()).toMatchObject({ ok: true, value: { lane: 'not-in-column', experiments: [{ id: link.id, state: 'concluded', verdict: 'improving', startedAt }] } })
    await refresh()
    const row = await prisma.taskExperiment.findUniqueOrThrow({ where: { id: link.id } })
    expect(row).toMatchObject({ lastError: null, snapshot: { metrics: [{ metricKey: 'conv', control: 6, treatment: 6.4 }] }, snapshotDigest: expect.any(String) })
    // The service made no recommendation this time, so the stored one goes.
    expect(await prisma.taskExperiment.count({ where: { id: link.id, recommendation: { equals: Prisma.DbNull } } })).toBe(1)
    const reports = await prisma.comment.findMany({ where: { taskId: task.id, systemEventType: 'EXPERIMENT_RESULT' } })
    expect(reports).toMatchObject([{ authorId: null, type: 'MARKDOWN', content: expect.stringContaining('conv: 6 → 6.4') }])
  })

  it('compare a verification with what the project holds when its window ends', async () => {
    const { refreshTaskExperiments } = await import('@/services/task-experiment.service')
    const task = await newTask()
    const now = Date.now()
    const window = { kind: 'verification', connectorId: null, externalKey: null, startedAt: new Date(now - DAY), baseline: { at: new Date(now - DAY).toISOString(), goals: [], guardrails: [] } }
    const [ended, open] = [await linkOf(task.id, { ...window, decideBy: new Date(now - HOUR) }), await linkOf(task.id, { ...window, decideBy: new Date(now + DAY) })]
    await refreshTaskExperiments(task.id)
    expect(await prisma.taskExperiment.findUnique({ where: { id: ended.id } })).toMatchObject({ state: 'concluded', verdict: 'inconclusive' })
    expect(await prisma.taskExperiment.findUnique({ where: { id: open.id } })).toMatchObject({ state: 'running', verdict: null, snapshot: { findings: [] } })
  })

  it('hold a task in the column until they pass, and remember who held it on the open links', async () => {
    const { resolveResultsForUpdate } = await import('@/services/task-results')
    const task = await newTask({ statusRole: 'doing', assignee: { connect: { id: ownerId } }, assigneeIds: [ownerId] })
    const move = () => resolveResultsForUpdate({ existingTask: task, data: { statusRole: 'results' }, requestedCompleted: undefined })
    expect(await move()).toMatchObject({ ok: false, code: 'RESULTS_NEEDS_CONDITION' })
    const [open, over] = [await linkOf(task.id), await linkOf(task.id, { state: 'concluded', verdict: 'improving' })]
    expect(await move()).toEqual({ ok: true, data: { statusRole: 'results', assigneeId: null, assigneeIds: [] } })
    const holder = async (id: string) => (await prisma.taskExperiment.findUniqueOrThrow({ where: { id } })).returnAssigneeId
    expect([await holder(open.id), await holder(over.id)]).toEqual([ownerId, null])
  })

  it('are walked stalest first, and only a task in the column is settled', async () => {
    const { runResultsSettlePass } = await import('@/services/task-experiment.service')
    await prisma.taskExperiment.deleteMany({ where: { projectId } })
    const task = await newTask({ statusRole: 'results' })
    const elsewhere = await newTask({ statusRole: 'doing' })
    const fresh = await linkOf(elsewhere.id, { fetchedAt: new Date() })
    const stale = await linkOf(elsewhere.id, { fetchedAt: new Date(Date.now() - DAY) })
    const never = await linkOf(task.id)
    await linkOf(elsewhere.id, { state: 'stopped' })

    const summary = await runResultsSettlePass({ limit: 2, fetchImpl: answer({ verdict: 'improving' }) })
    // `completed` is left out: completing a passed task is refused today, a bug with its own task.
    expect(summary).toMatchObject({ links: 2, capped: true, refreshed: 2, concluded: 2, failed: 0, tasksSettled: 1, handedBack: 0 })
    const state = async (id: string) => (await prisma.taskExperiment.findUniqueOrThrow({ where: { id } })).state
    expect([await state(never.id), await state(stale.id), await state(fresh.id)]).toEqual(['concluded', 'concluded', 'running'])
    expect(await prisma.task.findUnique({ where: { id: elsewhere.id } })).toMatchObject({ completed: false, statusRole: 'doing' })
  })

  it('settle a silent task in the column that had nothing left to refresh', async () => {
    const { runResultsSettlePass } = await import('@/services/task-experiment.service')
    await prisma.taskExperiment.deleteMany({ where: { projectId } })
    const task = await newTask({ statusRole: 'results' })
    await linkOf(task.id, { state: 'concluded', verdict: 'regressing' })
    await newTask({ statusRole: 'results' })
    expect(await runResultsSettlePass()).toMatchObject({ links: 0, tasksSettled: 1, handedBack: 1 })
    expect(await prisma.task.findUnique({ where: { id: task.id } })).toMatchObject({ completed: false, statusRole: null, assigneeId: ownerId })
  })
})

describe('small task helpers (ADEV-1773)', () => {
  it('say who gave a task its current assignee', async () => {
    const { loadTaskAssignments } = await import('@/lib/tasks/task-assigned-by')
    const agent = await person('agent', { isAIAgent: true })
    const [task, system] = [await newTask(), await newTask()]
    const at = Date.now() - DAY
    const event = (taskId: string, minute: number, extra: object) =>
      ({ taskId, actorType: 'user', kind: 'assigned', to: ownerId, createdAt: new Date(at + minute * 60_000), ...extra })
    await prisma.taskEvent.createMany({
      data: [
        event(task.id, 1, { actorId: ownerId }),
        event(task.id, 2, { actorId: agent.id }),
        event(task.id, 3, { actorId: ownerId, to: agent.id }),
        event(task.id, 4, { actorId: ownerId, kind: 'priority_changed' }),
        event(system.id, 1, { actorId: null }),
      ],
    })
    const found = await loadTaskAssignments([task, system].map(({ id }) => ({ id, assigneeId: ownerId })))
    expect([...found]).toEqual([[task.id, {
      assignedBy: { id: agent.id, name: 'agent', image: null, isAIAgent: true }, assignedAt: new Date(at + 2 * 60_000).toISOString(),
    }]])
  })

  it('stop a running workflow once, keeping what it recorded', async () => {
    const { cancelActiveCodingWorkflow } = await import('@/lib/tasks/cancel-active-coding-workflow')
    const task = await newTask()
    const stop = (reason: string) => cancelActiveCodingWorkflow({ taskId: task.id, reason })
    expect(await stop('nothing runs')).toEqual({ cancelled: false })
    const before = await prisma.codingTaskWorkflow.create({ data: { taskId: task.id, status: 'IMPLEMENTING', metadata: { plan: 'kept' } } })
    expect(await stop('Task deleted')).toEqual({ cancelled: true })
    expect(await stop('again')).toEqual({ cancelled: false })
    const after = await prisma.codingTaskWorkflow.findUniqueOrThrow({ where: { taskId: task.id } })
    expect(after).toMatchObject({ status: 'CANCELLED', metadata: { plan: 'kept', cancelReason: 'Task deleted', cancelledAt: expect.any(String) } })
    expect(after.updatedAt.getTime()).toBeGreaterThan(before.updatedAt.getTime())
  })

  it('refuse a parent that is missing, the task itself, or its own descendant', async () => {
    const { validateParentTask } = await import('@/lib/subtasks')
    const top = await newTask()
    const middle = await newTask({ parentTask: { connect: { id: top.id } } })
    const bottom = await newTask({ parentTask: { connect: { id: middle.id } } })
    expect(await validateParentTask(top.id)).toBeNull()
    expect(await validateParentTask(top.id, bottom.id)).toBeNull()
    expect(await validateParentTask('no-such-task', top.id)).toBe('Parent task not found')
    expect(await validateParentTask(top.id, top.id)).toBe('A task cannot be its own parent')
    expect(await validateParentTask(bottom.id, top.id)).toBe('Re-parenting would create a cycle')
  })

  it("open a short link on the task's board, else on its oldest list", async () => {
    const { resolveTaskLink } = await import('@/lib/task-link')
    const plain = await prisma.taskList.create({ data: buildListCreate(ownerId, { createdAt: new Date(Date.now() - 2 * DAY) }) })
    const older = await prisma.taskList.create({ data: buildListCreate(ownerId, { createdAt: new Date(Date.now() - 3 * DAY) }) })
    const key = `Z${Date.now().toString(36).slice(-4)}`.toUpperCase().replace(/[0-9]/g, 'Q')
    const open = async (n: number, lists: string[]) => {
      const { id } = await newTask({ identifier: `${key}-${n}`, sequence: n, lists: { connect: lists.map(list => ({ id: list })) } })
      return { id, target: await resolveTaskLink(`${key}-${n}`, ownerId) }
    }
    const board = await open(1, [plain.id, listId])
    expect(board.target).toEqual({ kind: 'redirect', href: `/lists/${listId}?task=${board.id}` })
    const two = await open(2, [plain.id, older.id])
    expect(two.target).toEqual({ kind: 'redirect', href: `/lists/${older.id}?task=${two.id}` })
    const none = await open(3, [])
    expect(none.target).toEqual({ kind: 'redirect', href: `/?task=${none.id}` })
  })

  it('know an agent from a person', async () => {
    const { isAgentActor, resetActorKindCache } = await import('@/services/task-event-audience')
    resetActorKindCache()
    const agent = await person('actor', { isAIAgent: true })
    expect([await isAgentActor(agent.id), await isAgentActor(ownerId), await isAgentActor('nobody')]).toEqual([true, false, false])
  })
})
