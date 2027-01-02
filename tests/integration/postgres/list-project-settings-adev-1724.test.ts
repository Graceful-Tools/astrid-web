import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1724: what a list or project shows and how it is set up, on real rows. Written and passing on
 * Prisma 7, then kept unchanged while the queries moved to Prisma 8, so it is the proof that the
 * answers and the stored rows did not change. Rows are seeded and read back with Prisma 7.
 */
const broadcast = vi.hoisted(() => vi.fn())
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: broadcast,
}))

const prefix = runPrefix('list-project-settings')
const MISSING = 'no-such-row'

let prisma: PrismaClient
let owner: string
let admin: string
let member: string
let guest: string
let stranger: string

const person = async (name: string) =>
  (await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test`, name }) })).id

/** A project with an admin and a member, holding one list that `guest` alone has a seat on. */
async function board() {
  const project = await prisma.project.create({
    data: {
      name: 'Board', color: DEFAULT_LIST_COLOR, ownerId: owner,
      members: { create: [{ userId: admin, role: 'admin' }, { userId: member, role: 'member' }] },
    },
  })
  const list = await prisma.taskList.create({
    data: buildListCreate(owner, {
      project: { connect: { id: project.id } }, listMembers: { create: [{ userId: guest, role: 'member' }] },
    }),
  })
  return { projectId: project.id, listId: list.id }
}

/** A list in no project: `admin` and `member` have those roles on the list itself. */
const loneList = async (overrides = {}) =>
  (await prisma.taskList.create({
    data: buildListCreate(owner, {
      listMembers: { create: [{ userId: admin, role: 'admin' }, { userId: member, role: 'member' }] }, ...overrides,
    }),
  })).id

const task = async (listId: string, overrides = {}) =>
  (await prisma.task.create({ data: buildTaskCreate(owner, listId, { title: `${prefix} task`, ...overrides }) })).id

const goalsOf = async (projectId: string) =>
  (await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).goalsAndGuardrails as any
/** Whether the column is SQL NULL, which a JSON `null` in it is not. */
const goalsAreNull = async (projectId: string) =>
  (await prisma.$queryRaw<Array<{ empty: boolean }>>`
    SELECT "goalsAndGuardrails" IS NULL AS empty FROM "Project" WHERE id = ${projectId}`)[0].empty

beforeAll(async () => {
  prisma = await connectAppPrisma()
  owner = await person('owner')
  admin = await person('admin')
  member = await person('member')
  guest = await person('guest')
  stranger = await person('stranger')
}, 60_000)

beforeEach(() => broadcast.mockClear())

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('goals and guardrails (ADEV-1724)', () => {
  const load = () => import('@/services/project-goals.service')
  const stated = (...ids: string[]) => ({ goals: ids.map(id => ({ id, statement: `Goal ${id}` })), guardrails: [] })

  it('are read by everyone working in the project, and by nobody else', async () => {
    const { getProjectGoals, setProjectGoals, loadProjectForMember } = await load()
    const { projectId } = await board()
    expect(await setProjectGoals(projectId, owner, stated('g1'))).toMatchObject({ ok: true })
    for (const [userId, canEdit] of [[owner, true], [admin, true], [member, false], [guest, false]] as const) {
      expect(await getProjectGoals(projectId, userId)).toMatchObject({
        ok: true, value: { projectId, projectName: 'Board', goals: [{ id: 'g1' }], canEdit },
      })
      expect((await loadProjectForMember(projectId, userId)).ok).toBe(true)
    }
    for (const id of [projectId, MISSING]) expect(await getProjectGoals(id, stranger)).toMatchObject({ ok: false, status: 404 })
  })

  it('are changed by the owner and an admin only', async () => {
    const { setProjectGoals } = await load()
    const { projectId } = await board()
    for (const userId of [member, guest]) {
      expect(await setProjectGoals(projectId, userId, stated('g1'))).toMatchObject({ ok: false, status: 403 })
    }
    expect(await setProjectGoals(projectId, stranger, stated('g1'))).toMatchObject({ ok: false, status: 404 })
    expect(await goalsAreNull(projectId)).toBe(true)
    expect(await setProjectGoals(projectId, admin, stated('g1'))).toMatchObject({ ok: true })
    expect((await goalsOf(projectId)).goals).toMatchObject([{ id: 'g1' }])
  })

  it('drop the links of a goal no longer stated, in this project alone, and clear to SQL NULL', async () => {
    const { setProjectGoals } = await load()
    const [{ projectId, listId }, other] = [await board(), await board()]
    await setProjectGoals(projectId, owner, stated('g1', 'g2'))
    const link = (id: string, goalId: string, taskId: string) =>
      prisma.goalLink.create({ data: { projectId: id, goalId, taskId, source: 'person', createdById: owner } })
    const taskId = await task(listId)
    await link(projectId, 'g1', taskId)
    await link(projectId, 'g2', taskId)
    await link(other.projectId, 'g2', await task(other.listId))
    const left = async (id: string) => (await prisma.goalLink.findMany({ where: { projectId: id } })).map(row => row.goalId)

    await setProjectGoals(projectId, owner, stated('g1'))
    expect(await left(projectId)).toEqual(['g1'])
    expect(await setProjectGoals(projectId, owner, null)).toMatchObject({ ok: true, value: { goals: [], guardrails: [] } })
    expect(await left(projectId)).toEqual([])
    expect(await goalsAreNull(projectId)).toBe(true)
    expect(await left(other.projectId)).toEqual(['g2'])
  })

  it('count each task once per goal, linked by itself or through its list', async () => {
    const { getProjectGoals, setProjectGoals } = await load()
    const { projectId, listId } = await board()
    await setProjectGoals(projectId, owner, stated('g1', 'g2', 'g3'))
    const [first] = [await task(listId), await task(listId)]
    const shared = { projectId, source: 'person', createdById: owner }
    await prisma.goalLink.create({ data: { ...shared, goalId: 'g1', listId } })
    await prisma.goalLink.create({ data: { ...shared, goalId: 'g1', taskId: first } })
    await prisma.goalLink.create({ data: { ...shared, goalId: 'g2', taskId: first } })
    expect(await getProjectGoals(projectId, guest)).toMatchObject({ value: { workByGoal: { g1: 2, g2: 1 } } })
  })

  it('take a measurement from anyone working there, and a guardrail reading from the server', async () => {
    const { recordGoalMeasurement, recordGuardrailReading, setProjectGoals } = await load()
    const { projectId } = await board()
    const source = { connectorId: 'c1', metricKey: 'up' }
    await setProjectGoals(projectId, owner, {
      ...stated('g1'),
      guardrails: [{ id: 'r1', statement: 'Stay up', kind: 'enforced', check: { type: 'metric', source, op: '>=', threshold: 99 } }],
    })
    const before = (await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).updatedAt

    expect(await recordGoalMeasurement(projectId, stranger, 'g1', { current: 'no' }, 'x')).toMatchObject({ ok: false, status: 404 })
    expect(await recordGoalMeasurement(projectId, guest, 'g1', { current: 'half' }, guest)).toMatchObject({ ok: true })
    const at = new Date()
    expect(await recordGuardrailReading(projectId, source, { value: 99.5, at })).toBe(1)
    expect(await recordGuardrailReading(projectId, { ...source, metricKey: 'other' }, { value: 1, at })).toBe(0)
    expect(await recordGuardrailReading(MISSING, source, { value: 1, at })).toBe(0)

    const saved = await goalsOf(projectId)
    expect(saved.goals[0]).toMatchObject({ current: 'half', history: [{ by: guest }] })
    expect(saved.guardrails[0].check).toMatchObject({ current: 99.5, measuredAt: at.toISOString() })
    expect((await prisma.project.findUniqueOrThrow({ where: { id: projectId } })).updatedAt.getTime()).toBeGreaterThan(before.getTime())
  })

  it('of a list in no project live in a quiet one, made on the first save', async () => {
    const { getListGoals, goalsForLists, setListGoals } = await load()
    const [listId, empty, inBoard] = [await loneList(), await loneList(), await board()]
    expect(await getListGoals(listId, member)).toMatchObject({ ok: true, value: { projectId: null, goals: [], canEdit: false } })
    for (const userId of [stranger]) expect(await getListGoals(listId, userId)).toMatchObject({ ok: false, status: 404 })
    expect(await setListGoals(listId, member, stated('g1'))).toMatchObject({ ok: false, status: 403 })

    const saved = await setListGoals(listId, admin, stated('g1'))
    expect(saved).toMatchObject({ ok: true, value: { listId, goals: [{ id: 'g1' }], canEdit: true } })
    const row = await prisma.taskList.findUniqueOrThrow({ where: { id: listId } })
    expect(row).toMatchObject({ projectId: null, goalsProjectId: (saved as any).value.projectId })

    // A list in a project edits that project's goals, which its own members may not.
    expect(await setListGoals(inBoard.listId, guest, stated('g2'))).toMatchObject({ ok: false, status: 403 })
    expect(await setListGoals(inBoard.listId, owner, stated('g2'))).toMatchObject({ ok: true, value: { projectId: inBoard.projectId } })

    const forAgents = await goalsForLists([inBoard.listId, empty, listId, listId, MISSING])
    expect(forAgents.map(entry => [entry.projectId, entry.listIds])).toEqual([
      [inBoard.projectId, [inBoard.listId]], [row.goalsProjectId, [listId]],
    ])
  })
})

describe('connectors (ADEV-1724)', () => {
  const load = () => import('@/services/project-connectors.service')
  const stored = (id: string) => prisma.projectConnector.findUniqueOrThrow({ where: { id } })

  beforeAll(() => {
    vi.stubEnv('ASTRID_SIGNAL_SERVICES', JSON.stringify([
      { key: 'acme', kind: 'metric', name: 'Acme', baseUrl: 'https://acme.example.com', secretEnv: 'ADEV_1724_KEY' },
    ]))
    vi.stubEnv('ADEV_1724_KEY', 'k')
  })
  afterAll(() => vi.unstubAllEnvs())

  it('are made, listed oldest first with what uses them, renamed and deleted', async () => {
    const service = await load()
    const { setProjectGoals } = await import('@/services/project-goals.service')
    const [{ projectId, listId }, other] = [await board(), await board()]
    const make = async (id: string, name: string) => {
      const made = await service.createConnector(id, admin, { kind: 'metric', serviceKey: 'acme', name })
      if (!made.ok) throw new Error(made.error)
      return made.value
    }
    const first = await make(projectId, 'First')
    const second = await make(projectId, 'Second')
    const elsewhere = await make(other.projectId, 'Elsewhere')
    expect(await stored(first.id)).toMatchObject({
      projectId, kind: 'metric', serviceKey: 'acme', name: 'First', endpointUrl: null, credentialEnc: null, config: null, state: 'ok', createdById: admin,
    })

    await setProjectGoals(projectId, owner, {
      goals: [{ id: 'g1', statement: 'Grow', metric: { direction: 'up', source: { connectorId: first.id, metricKey: 'mrr' } } }], guardrails: [],
    })
    const experiment = { taskId: await task(listId), kind: 'experiment' }
    for (const row of [
      { projectId, connectorId: second.id }, { projectId, connectorId: second.id },
      { projectId, connectorId: null }, { projectId: other.projectId, connectorId: second.id },
    ]) await prisma.taskExperiment.create({ data: { ...experiment, ...row } })

    const listed = await service.listConnectors(projectId, owner)
    expect(listed.ok && listed.value.connectors.map(({ name, usedBy }) => [name, usedBy])).toEqual([
      ['First', { goals: 1, guardrails: 0, tasks: 0 }], ['Second', { goals: 0, guardrails: 0, tasks: 2 }],
    ])

    expect(await service.updateConnector(projectId, first.id, admin, { name: 'Renamed' })).toMatchObject({ ok: true, value: { id: first.id, name: 'Renamed' } })
    // A save that changes nothing answers with the connector as it is.
    expect(await service.updateConnector(projectId, first.id, admin, {})).toMatchObject({ ok: true, value: { id: first.id, name: 'Renamed' } })
    // A connector of another project is not found from this one, and stays as it is.
    for (const id of [elsewhere.id, MISSING]) {
      expect(await service.updateConnector(projectId, id, admin, { name: 'Taken' })).toMatchObject({ ok: false, status: 404 })
      expect(await service.testConnector(projectId, id, admin, {})).toMatchObject({ ok: false, status: 404 })
      expect(await service.deleteConnector(projectId, id, admin)).toMatchObject({ ok: false, status: 404 })
    }
    expect((await stored(elsewhere.id)).name).toBe('Elsewhere')

    expect(await service.deleteConnector(projectId, first.id, admin)).toEqual({ ok: true, value: { deleted: true } })
    expect((await prisma.projectConnector.findMany({ where: { projectId } })).map(row => row.id)).toEqual([second.id])
  })

  it('refuse a plain member and do not say the project exists to anybody else', async () => {
    const { createConnector, listConnectors } = await load()
    const { projectId } = await board()
    const body = { kind: 'metric', serviceKey: 'acme' }
    expect(await createConnector(projectId, member, body)).toMatchObject({ ok: false, status: 403 })
    for (const userId of [guest, stranger]) {
      expect(await createConnector(projectId, userId, body)).toMatchObject({ ok: false, status: 404 })
      expect(await listConnectors(projectId, userId)).toMatchObject({ ok: false, status: 404 })
    }
    expect(await prisma.projectConnector.count({ where: { projectId } })).toBe(0)
  })

  it('keep how the last call went, and forget when to retry once one works', async () => {
    const { connectorFailureText, createConnector, recordConnectorOutcome, testConnector } = await load()
    const { projectId } = await board()
    const made = await createConnector(projectId, owner, { kind: 'metric', serviceKey: 'acme' })
    if (!made.ok) throw new Error(made.error)
    const { id } = made.value
    const now = new Date()

    await recordConnectorOutcome(id, { ok: false, error: 'Too  many', retryAfterSeconds: 60 }, now)
    expect(await stored(id)).toMatchObject({
      state: 'error', lastError: connectorFailureText('Too  many'), lastPolledAt: now, lastOkAt: null,
      config: { retryNotBefore: new Date(now.getTime() + 60_000).toISOString() },
    })
    await recordConnectorOutcome(id, { ok: true }, now)
    expect(await stored(id)).toMatchObject({ state: 'ok', lastError: null, lastOkAt: now, config: null })
    const [{ empty }] = await prisma.$queryRaw<Array<{ empty: boolean }>>`
      SELECT config IS NULL AS empty FROM "ProjectConnector" WHERE id = ${id}`
    expect(empty).toBe(true)

    const refused = (async () => new Response('no', { status: 401 })) as unknown as typeof fetch
    expect(await testConnector(projectId, id, owner, {}, refused)).toMatchObject({
      ok: true, value: { ok: false, connector: { id, state: 'error', lastOkAt: now.toISOString() } },
    })
  })
})

describe('board columns (ADEV-1724)', () => {
  it('come from the project of the list', async () => {
    const { hydrateBoardStates } = await import('@/lib/lists/board-states')
    const { projectId } = await board()
    await prisma.project.update({
      where: { id: projectId }, data: { customStates: [{ role: 'custom-review', name: 'Review', order: 3, description: 'private' }] },
    })
    const read = async (id: string | null) => {
      const list: { projectId: string | null; boardStates?: unknown } = { projectId: id }
      await hydrateBoardStates(list as never)
      return list
    }
    expect((await read(projectId)).boardStates).toEqual([{ role: 'custom-review', name: 'Review', order: 3 }])
    expect((await read(MISSING)).boardStates).toEqual([])
    expect(await read(null)).toEqual({ projectId: null })
  })
})

describe("a person's own view of a list (ADEV-1724)", () => {
  it('is saved for them alone, keeps what was not sent, and can be reset', async () => {
    const { hydrateListViewPreferences, hydrateSingleListViewPreferences, resetListViewPreferences, saveListViewPreferences } =
      await import('@/lib/list-view-preferences')
    const [listId, second] = [await loneList(), await loneList()]
    const save = (userId: string, id: string, preferences: object) => saveListViewPreferences({ userId, listId: id, preferences })
    const row = (userId: string) => prisma.userListViewPreference.findUnique({ where: { userId_listId: { userId, listId } } })

    await save(admin, listId, { sortBy: 'priority', filterPriority: '3' })
    const first = await row(admin)
    await save(admin, listId, { filterPriority: null, filterDueDate: 'today' })
    await save(member, listId, { sortBy: 'when' })
    await save(admin, second, { sortBy: 'manual' })
    const saved = await row(admin)
    expect(saved).toMatchObject({ id: first!.id, sortBy: 'priority', filterPriority: null, filterDueDate: 'today' })
    expect(saved!.updatedAt.getTime()).toBeGreaterThan(first!.updatedAt.getTime())

    const lists = async (userId: string) =>
      (await hydrateListViewPreferences([{ id: listId, sortBy: 'auto' }, { id: second, sortBy: 'auto' }], userId)).map(list => list.sortBy)
    expect(await lists(admin)).toEqual(['priority', 'manual'])
    expect(await lists(member)).toEqual(['when', 'auto'])
    expect(await hydrateSingleListViewPreferences({ id: listId, sortBy: 'auto' }, member)).toMatchObject({ sortBy: 'when' })
    expect(await hydrateSingleListViewPreferences({ id: listId, sortBy: 'auto' }, owner)).toMatchObject({ sortBy: 'auto' })

    await resetListViewPreferences({ userId: admin, listId })
    expect(await row(admin)).toBeNull()
    expect(await lists(admin)).toEqual(['auto', 'manual'])
    expect(await row(member)).not.toBeNull()
  })

  it('takes two first saves at once', async () => {
    const { saveListViewPreferences } = await import('@/lib/list-view-preferences')
    const listId = await loneList()
    await Promise.all(['auto', 'when', 'manual', 'priority'].map(sortBy =>
      saveListViewPreferences({ userId: owner, listId, preferences: { sortBy } })))
    expect(await prisma.userListViewPreference.count({ where: { listId } })).toBe(1)
  })
})

describe('manual order (ADEV-1724)', () => {
  it('is set by whoever may edit the tasks, and is answered and sent with the list', async () => {
    const { setListManualOrder } = await import('@/lib/list-manual-order')
    const { projectId, listId } = await board()
    const start = Date.now()
    const ids: string[] = []
    for (let i = 0; i < 3; i++) ids.push(await task(listId, { createdAt: new Date(start + i * 1000) }))
    const elsewhere = await task(await loneList())

    expect(await setListManualOrder({ listId, userId: stranger, order: ids })).toMatchObject({ ok: false, status: 403 })
    expect(await setListManualOrder({ listId: MISSING, userId: owner, order: ids })).toMatchObject({ ok: false, status: 404 })
    expect((await prisma.taskList.findUniqueOrThrow({ where: { id: listId } })).manualSortOrder).toBeNull()

    // `member` is here through the project alone. Tasks left out follow, oldest first.
    const result = await setListManualOrder({ listId, userId: member, order: [ids[2], elsewhere, ids[2]] })
    const order = [ids[2], ids[0], ids[1]]
    expect(result).toMatchObject({
      ok: true, order,
      list: {
        id: listId, projectId, manualSortOrder: order,
        owner: { id: owner, name: 'owner', email: `${prefix}-owner@example.test`, image: null },
        listMembers: [{ userId: guest, role: 'member' }],
      },
    })
    const saved = await prisma.taskList.findUniqueOrThrow({
      where: { id: listId },
      include: { owner: { select: { id: true, name: true, email: true, image: true } }, listMembers: { select: { userId: true, role: true } } },
    })
    // The answer is the row as Prisma 7 reads it, field for field.
    expect(JSON.parse(JSON.stringify(result.ok && result.list))).toEqual(JSON.parse(JSON.stringify(saved)))
    expect(new Set(broadcast.mock.calls.flatMap(([recipients]) => recipients))).toEqual(new Set([owner, admin, member, guest]))
  })
})

describe('insights (ADEV-1724)', () => {
  it('count the work in the window, whichever way a task belongs to it', async () => {
    const { loadListInsights } = await import('@/services/list-insights.service')
    const { LANE_HISTORY_START } = await import('@/lib/list-insights')
    const { listId } = await board()
    const now = new Date()
    const ago = (days: number) => new Date(now.getTime() - days * 86_400_000)
    const old = { createdAt: new Date(LANE_HISTORY_START.getTime() - 86_400_000) }
    const event = (taskId: string, kind: string, createdAt: Date, change: { from?: string; to?: string } = {}) =>
      prisma.taskEvent.create({ data: { taskId, kind, actorId: member, actorType: 'user', createdAt, ...change } })

    await task(listId, { createdAt: ago(1) })
    await task(listId, { createdAt: ago(3), completed: true, completedAt: ago(1), assignee: { connect: { id: member } } })
    // Old tasks, each in the answer for one reason alone: an edit, a comment, a lane it left.
    await event(await task(listId, old), 'title_changed', ago(2))
    const commented = await task(listId, old)
    for (const [authorId, createdAt] of [[guest, ago(1)], [guest, ago(60)], [null, ago(1)]] as const) {
      await prisma.comment.create({ data: { taskId: commented, authorId, content: 'hi', createdAt } })
    }
    const moved = await task(listId, { ...old, statusRole: 'doing' })
    await event(moved, 'status_changed', ago(10), { to: 'ready' })
    await event(moved, 'status_changed', ago(4), { from: 'ready', to: 'doing' })
    // Nothing happened to this one, and this one is on another list.
    await task(listId, old)
    await task(await loneList(), { createdAt: ago(1) })

    const options = { days: 7, timeZone: 'UTC', now } as const
    expect(await loadListInsights(listId, stranger, options)).toBeNull()
    expect(await loadListInsights(MISSING, owner, options)).toBeNull()

    const insights = (await loadListInsights(listId, member, options))!
    expect(insights.totals).toEqual({ created: 2, completed: 1 })
    const by = (userId: string) => insights.contributors.find(person => person.userId === userId)
    expect(by(member)).toMatchObject({ name: 'member', completed: 1, edited: 2, isAIAgent: false })
    expect(by(guest)).toMatchObject({ name: 'guest', supported: 1, commented: 1 })
    expect(insights.lanes?.find(lane => lane.role === 'ready')).toMatchObject({ medianMs: 6 * 86_400_000, sampleSize: 1 })
  })
})
