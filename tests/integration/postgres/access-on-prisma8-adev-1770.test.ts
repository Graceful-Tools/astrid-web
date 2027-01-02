import { randomUUID } from 'node:crypto'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { DEFAULT_LIST_COLOR } from '@/lib/brand/colors'
import { agentsOwnedByWhere } from '@/lib/custom-agents/agent-list-seats'
import { onListWhere } from '@/lib/list-people'
import { listVisibilityWhere } from '@/lib/list-permissions'
import type { Prisma8Client } from '@/lib/prisma8'
import { agentOwnedByOneOf, assignedTo, inProject, offList, onList } from '@/lib/prisma8-access'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectBothClients, runPrefix } from './support/db'

/**
 * ADEV-1770: everything that gives or ends access to a list or project, on Prisma 8.
 *
 * The first half holds each access condition to the Prisma 7 `where` it is the twin of. The second
 * covers what only mocks covered before the move (list pictures, making projects, board columns, the
 * Google opt-out); it passed on Prisma 7 first, unchanged. Who loses access when somebody leaves is
 * held by access-matrix-adev-1584, departed-member-agents-adev-1374 and project-members-adev-1581.
 */
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: vi.fn(async () => {}),
}))

const prefix = runPrefix('access-prisma8')
let prisma: PrismaClient
let db: Prisma8Client

const person = async (name: string, overrides: object = {}) =>
  (await prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}-${randomUUID()}@example.test`, name, ...overrides }) })).id
const listOf = async (ownerId: string, overrides: object = {}) =>
  (await prisma.taskList.create({ data: buildListCreate(ownerId, overrides) })).id
const projectOf = async (ownerId: string, memberIds: string[] = []) =>
  (await prisma.project.create({
    data: {
      name: `${prefix} project`, color: DEFAULT_LIST_COLOR, ownerId,
      members: { create: memberIds.map(userId => ({ userId, role: 'member' })) },
    },
  })).id
const inThe = (projectId: string) => ({ project: { connect: { id: projectId } } })
const seat = (userId: string, role = 'member') => ({ listMembers: { create: [{ userId, role }] } })
const wire = (value: unknown) => JSON.parse(JSON.stringify(value))
const ids = (rows: Array<{ id: string }>) => rows.map(row => row.id).sort()

beforeAll(async () => {
  ;({ prisma, db } = await connectBothClients())
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('the access conditions match the rows Prisma 7 matches (ADEV-1770)', () => {
  const people = {} as Record<'owner' | 'seated' | 'viewer' | 'projectOwner' | 'projectMember' | 'siblingGuest' | 'stranger', string>
  let lists: string[]
  let projects: string[]

  beforeAll(async () => {
    for (const name of ['owner', 'seated', 'viewer', 'projectOwner', 'projectMember', 'siblingGuest', 'stranger'] as const) {
      people[name] = await person(name)
    }
    const project = await projectOf(people.projectOwner, [people.projectMember])
    projects = [project, await projectOf(people.owner)]
    lists = [
      await listOf(people.owner),
      await listOf(people.owner, { listMembers: { create: [{ userId: people.seated, role: 'admin' }, { userId: people.viewer, role: 'viewer' }] } }),
      await listOf(people.owner, { ...inThe(project), ...seat(people.seated) }),
      await listOf(people.projectMember, { ...inThe(project), ...seat(people.siblingGuest) }),
      await listOf(people.projectOwner, { ...inThe(project), listType: 'status' }),
      await listOf(people.owner, { privacy: 'PUBLIC' }),
    ]
  })

  it('for who is on a list, and who is not', async () => {
    const expected: Record<keyof typeof people, number[]> = {
      owner: [0, 1, 2, 5], seated: [1, 2], viewer: [1], projectOwner: [2, 3, 4], projectMember: [2, 3, 4], siblingGuest: [3], stranger: [],
    }
    for (const [name, userId] of Object.entries(people)) {
      const among = db.orm.public.TaskList.where(list => list.id.in(lists)).select('id')
      const on = ids(await among.where(onList(userId)).all())
      expect(on, name).toEqual(expected[name as keyof typeof people].map(index => lists[index]).sort())
      expect(ids(await among.where(offList(userId)).all()), name).toEqual(lists.filter(id => !on.includes(id)).sort())
      for (const where of [onListWhere(userId), listVisibilityWhere(userId, { includePublic: false, reachesTasks: true })]) {
        expect(ids(await prisma.taskList.findMany({ where: { AND: [{ id: { in: lists } }, where] }, select: { id: true } })), name).toEqual(on)
      }
    }
  })

  it('for who is in a project', async () => {
    for (const [name, userId] of Object.entries(people)) {
      const moved = await db.orm.public.Project.where(project => project.id.in(projects)).where(inProject(userId)).select('id').all()
      const before = await prisma.project.findMany({
        where: { id: { in: projects }, OR: [{ ownerId: userId }, { members: { some: { userId } } }] }, select: { id: true },
      })
      expect(ids(moved), name).toEqual(ids(before))
    }
  })

  it('for whose agent it is, by the column or by what registering wrote', async () => {
    const agent = (overrides: object) => person('agent', { isAIAgent: true, aiAgentType: 'openclaw_worker', ...overrides })
    const made = [
      await agent({ agentOwner: { connect: { id: people.owner } } }),
      await agent({ aiAgentConfig: JSON.stringify({ registeredBy: people.owner }) }),
      await agent({ aiAgentConfig: JSON.stringify({ registeredBy: people.seated }) }),
      await agent({}),
      await person('shared', { isAIAgent: true, aiAgentType: 'claude_agent', agentOwner: { connect: { id: people.owner } } }),
    ]
    for (const [owners, found] of [[[people.owner], [0, 1]], [[people.owner, people.seated], [0, 1, 2]], [[people.stranger], []]] as const) {
      const moved = await db.orm.public.User.where(user => user.id.in(made)).where(agentOwnedByOneOf([...owners])).select('id').all()
      expect(ids(moved)).toEqual(found.map(index => made[index]).sort())
      const before = await prisma.user.findMany({ where: { AND: [{ id: { in: made } }, agentsOwnedByWhere([...owners])] }, select: { id: true } })
      expect(ids(before)).toEqual(ids(moved))
    }
  })

  it('for who has a task, leading it or sharing it', async () => {
    const task = async (overrides: object) =>
      (await prisma.task.create({ data: buildTaskCreate(people.owner, lists[0], { title: `${prefix} held`, ...overrides }) })).id
    const led = await task({ assignee: { connect: { id: people.seated } } })
    const shared = await task({ assignee: { connect: { id: people.owner } }, assigneeIds: [people.owner, people.seated] })
    const other = await task({ assignee: { connect: { id: people.owner } }, assigneeIds: [people.owner] })
    const moved = await db.orm.public.Task
      .where(row => row.id.in([led, shared, other])).where(assignedTo(people.seated)).select('id').all()
    expect(ids(moved)).toEqual([led, shared].sort())
  })

  it('and the list shapes read what their Prisma 7 selects read', async () => {
    const { seatList, projectList, v1List, withTaskCount } = await import('@/lib/prisma8-shapes')
    const { SEAT_LIST_SELECT } = await import('@/lib/custom-agents/agent-list-seats')
    const { PROJECT_LIST_SELECT } = await import('@/lib/project-lists')
    const { V1_LIST_READ_INCLUDE } = await import('@/lib/lists/v1-list-shape')
    const models = db.orm.public
    // Neither client promises an order for related rows that nobody sorted, nor for columns.
    const settled = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(settled).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      if (value === null || typeof value !== 'object') return value
      return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, inner]) => [key, settled(inner)]))
    }
    for (const id of lists) {
      const where = { id }
      const v1 = await v1List(models).where(where).first()
      const pairs = [
        [await models.TaskList.with(seatList(models)).where(where).first(), await prisma.taskList.findUnique({ where, select: SEAT_LIST_SELECT })],
        [await models.TaskList.with(projectList(models)).where(where).first(), await prisma.taskList.findUnique({ where, select: PROJECT_LIST_SELECT })],
        [withTaskCount(v1!), await prisma.taskList.findUnique({ where, include: V1_LIST_READ_INCLUDE })],
      ]
      for (const [moved, before] of pairs) {
        expect(moved).not.toBeNull()
        expect(settled(wire(moved))).toEqual(settled(wire(before)))
      }
    }
  })
})

describe('list pictures (ADEV-1770)', () => {
  const picture = async (uploadedBy: string, listId?: string) => {
    const blobUrl = `https://example.test/uploads/${prefix}/generated-${randomUUID()}.png`
    await prisma.secureFile.create({
      data: { blobUrl, originalName: 'a.png', mimeType: 'image/png', fileSize: 1, uploadedBy, attachTarget: 'list-image', ...(listId ? { listId } : {}) },
    })
    return blobUrl
  }
  const holder = async (blobUrl: string) => (await prisma.secureFile.findUniqueOrThrow({ where: { blobUrl } })).listId
  const imageOf = async (id: string) => (await prisma.taskList.findUniqueOrThrow({ where: { id } })).imageUrl
  const save = async (listId: string, imageUrl: string | null, actorId: string) => {
    const { updateListWithSideEffects } = await import('@/services/list-update.service')
    const before = await prisma.taskList.findUniqueOrThrow({
      where: { id: listId },
      include: { listMembers: { select: { userId: true, role: true } }, project: { select: { ownerId: true, members: { select: { userId: true, role: true } } } } },
    })
    return updateListWithSideEffects({ before, data: { imageUrl }, actor: { id: actorId } })
  }

  it('are claimed by the list that uses them and let go when it changes', async () => {
    const owner = await person('pictures')
    const list = await listOf(owner)
    const [first, second] = [await picture(owner), await picture(owner)]
    expect((await save(list, first, owner)).imageUrl).toBe(first)
    expect(await holder(first)).toBe(list)
    await save(list, second, owner)
    expect([await holder(first), await holder(second)]).toEqual([null, list])
    await save(list, null, owner)
    expect([await holder(second), await imageOf(list)]).toEqual([null, null])
  })

  it('are refused when they are another list\'s, another person\'s or gone, and nothing is saved', async () => {
    const [owner, other] = [await person('pictures'), await person('pictures')]
    const [list, second] = [await listOf(owner), await listOf(owner)]
    const taken = await picture(owner, second)
    for (const url of [taken, await picture(other), `https://example.test/uploads/${prefix}/generated-${randomUUID()}.png`]) {
      await expect(save(list, url, owner)).rejects.toThrow('already attached to another list')
    }
    expect([await imageOf(list), await holder(taken)]).toEqual([null, second])
  })

  it('go to one of two lists that ask at the same moment', async () => {
    const owner = await person('pictures')
    const lists = [await listOf(owner), await listOf(owner)]
    const url = await picture(owner)
    const results = await Promise.allSettled(lists.map(id => save(id, url, owner)))
    expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    const winner = lists[results.findIndex(result => result.status === 'fulfilled')]
    expect(await holder(url)).toBe(winner)
    expect(await Promise.all(lists.map(imageOf))).toEqual(lists.map(id => (id === winner ? url : null)))
  })

  it('outlive the list they were on', async () => {
    const owner = await person('pictures')
    const list = await listOf(owner)
    const url = await picture(owner)
    await save(list, url, owner)
    const { deleteListWithSideEffects } = await import('@/services/list-update.service')
    await deleteListWithSideEffects({ listId: list, actor: { id: owner } })
    expect(await prisma.taskList.count({ where: { id: list } })).toBe(0)
    expect(await holder(url)).toBeNull()
  })
})

describe('saving a list (ADEV-1770)', () => {
  const save = async (listId: string, data: Record<string, unknown>, actorId: string) => {
    const { updateListWithSideEffects } = await import('@/services/list-update.service')
    const before = await prisma.taskList.findUniqueOrThrow({
      where: { id: listId }, include: { listMembers: { select: { userId: true, role: true } }, project: { select: { ownerId: true, members: { select: { userId: true, role: true } } } } },
    })
    return updateListWithSideEffects({ before, data, actor: { id: actorId } })
  }

  it('answers with the row every list response is made from', async () => {
    const [owner, member] = [await person('saves'), await person('saves')]
    const project = await projectOf(owner, [member])
    const list = await listOf(owner, { ...inThe(project), ...seat(member) })
    await prisma.listInvite.create({ data: { listId: list, email: `${prefix}-invited@example.test`, token: randomUUID(), role: 'member', createdBy: owner } })
    await prisma.task.create({ data: buildTaskCreate(owner, list, { title: `${prefix} counted` }) })
    const saved = await save(list, { name: 'After', aiAgentsEnabled: { enabledTypes: ['claude'], defaultAgentId: null }, manualSortOrder: ['b', 'a'] }, owner)
    const { V1_LIST_READ_INCLUDE } = await import('@/lib/lists/v1-list-shape')
    const stored = await prisma.taskList.findUniqueOrThrow({ where: { id: list }, include: V1_LIST_READ_INCLUDE })
    expect(wire(saved)).toEqual(wire(stored))
    expect(stored).toMatchObject({ name: 'After', manualSortOrder: ['b', 'a'], _count: { tasks: 1 } })
  })

  it('moves `updatedAt`, which is how a device finds the change, and only for a change', async () => {
    const owner = await person('saves')
    const list = await listOf(owner, { recentlyCompletedWindow: { kind: 'days', days: 3 } })
    const old = new Date(Date.now() - 60_000)
    await prisma.$executeRaw`UPDATE "TaskList" SET "updatedAt" = ${old} WHERE id = ${list}`
    const now = () => prisma.taskList.findUniqueOrThrow({ where: { id: list } })
    // What a save of somebody's own sort or filter sends: nothing of the list's.
    expect((await save(list, {}, owner)).updatedAt).toEqual(old)
    expect((await now()).updatedAt).toEqual(old)
    await save(list, { recentlyCompletedWindow: null }, owner)
    expect((await now()).recentlyCompletedWindow).toBeNull()
    expect((await now()).updatedAt.getTime()).toBeGreaterThan(old.getTime())
  })

  it('remembers the Google list a deleted one mirrored', async () => {
    const owner = await person('saves')
    const list = await listOf(owner)
    const integration = await prisma.integration.create({
      data: { userId: owner, provider: 'GOOGLE_TASKS', metadata: { mode: 'all', excludedTasklists: 'old' } },
    })
    await prisma.externalListLink.create({
      data: { integrationId: integration.id, userId: owner, astridListId: list, provider: 'GOOGLE_TASKS', remoteContainerId: 'mirrored' },
    })
    const { deleteListWithSideEffects } = await import('@/services/list-update.service')
    await deleteListWithSideEffects({ listId: list, actor: { id: owner } })
    expect((await prisma.integration.findUniqueOrThrow({ where: { id: integration.id } })).metadata)
      .toEqual({ mode: 'all', excludedTasklists: 'old,mirrored' })
  })
})

describe('making a project (ADEV-1770)', () => {
  const PERSON = { select: { id: true, name: true, email: true, image: true, isAIAgent: true } }
  /** The project as the list of projects has always sent it. */
  const stored = (id: string) => prisma.project.findUniqueOrThrow({
    where: { id },
    include: {
      owner: PERSON, keyAliases: { select: { key: true } }, members: { include: { user: PERSON } },
      lists: {
        include: { owner: PERSON, listMembers: { include: { user: PERSON } } },
        orderBy: [{ listType: 'asc' }, { createdAt: 'asc' }],
      },
    },
  })

  it('makes its owner an admin of it, and lists it for the people in it alone', async () => {
    const service = await import('@/lib/projects-service')
    const [owner, member, stranger] = [await person('makes'), await person('makes'), await person('makes')]
    const made = await service.createProjectForUser(owner, { name: `${prefix} made` })
    expect(made).toMatchObject({ ownerId: owner, color: DEFAULT_LIST_COLOR, members: [{ userId: owner, role: 'admin' }] })
    expect(wire(made)).toEqual(wire(await stored(made.id)))

    await prisma.projectMember.create({ data: { projectId: made.id, userId: member, role: 'member' } })
    await listOf(owner, { ...inThe(made.id), ...seat(stranger) })
    await listOf(owner, { ...inThe(made.id), listType: 'label' })
    for (const userId of [owner, member]) {
      const [listed, ...rest] = await service.listProjectsForUser(userId)
      expect(rest).toEqual([])
      const { members, ...project } = await stored(made.id)
      expect(wire({ ...listed, members: null })).toEqual(wire({ ...project, members: null }))
      expect(wire(listed.members)).toEqual(expect.arrayContaining(wire(members)))
    }
    // On one list of it, but not in it.
    expect(await service.listProjectsForUser(stranger)).toEqual([])
  })

  it('turns a list into a board once, and only for its owner', async () => {
    const service = await import('@/lib/projects-service')
    const [owner, admin] = [await person('makes'), await person('makes')]
    const list = await listOf(owner, { name: 'Board', ...seat(admin, 'admin') })
    expect(await service.createProjectFromList(admin, list)).toEqual({ error: 'forbidden' })
    expect(await service.createProjectFromList(owner, 'no-such-list')).toEqual({ error: 'list_not_found' })

    const result = await service.createProjectFromList(owner, list)
    if ('error' in result) throw new Error(result.error)
    expect(wire(result.project)).toEqual(wire(await stored(result.project.id)))
    expect(wire(result.list)).toEqual(wire(await prisma.taskList.findUniqueOrThrow({ where: { id: list } })))
    expect(result.list).toMatchObject({ projectId: result.project.id, listType: 'regular', projectJoinedAt: expect.any(Date) })
    expect(await service.createProjectFromList(owner, list)).toMatchObject({ error: 'invalid' })
  })

  it('keeps one home for a list\'s goals when two people save first at once, and the board adopts it', async () => {
    const service = await import('@/lib/projects-service')
    const [owner, admin] = [await person('makes'), await person('makes')]
    const list = await listOf(owner, seat(admin, 'admin'))
    const made = await Promise.all([owner, admin, owner].map(id => service.createProjectFromList(id, list, { goalsOnly: true })))
    const found = new Set(made.map(result => ('error' in result ? result.error : result.project.id)))
    expect(found.size).toBe(1)
    const [goals] = found
    expect(await prisma.project.findMany({ where: { ownerId: owner }, select: { id: true, goalsOnly: true } })).toEqual([{ id: goals, goalsOnly: true }])
    expect(await service.listProjectsForUser(owner)).toEqual([])

    await service.createProjectFromList(owner, list)
    expect(await prisma.taskList.findUniqueOrThrow({ where: { id: list } })).toMatchObject({ projectId: goals, goalsProjectId: null })
    expect((await service.listProjectsForUser(owner)).map(project => project.id)).toEqual([goals])
  })

  it('says who may put a list in it, and who may move one', async () => {
    const service = await import('@/lib/projects-service')
    const [owner, admin, member, stranger] = [await person('may'), await person('may'), await person('may'), await person('may')]
    const project = await projectOf(owner, [admin, member])
    await prisma.projectMember.updateMany({ where: { projectId: project, userId: admin }, data: { role: 'admin' } })
    const answers = async (ask: (id: string, userId: string) => Promise<object>) =>
      Promise.all([owner, admin, member, stranger].map(userId => ask(project, userId)))
    const [yes, no] = [{ ok: true }, { error: 'forbidden' }]
    expect(await answers(service.authorizeProjectAttach)).toEqual([yes, yes, yes, no])
    expect(await answers(service.authorizeProjectListMove)).toEqual([yes, yes, no, no])
    expect(await answers(service.authorizeBoardOwner)).toEqual([yes, no, no, no])
    expect(await service.authorizeProjectAttach('no-such-project', owner)).toEqual({ error: 'not_found' })
    expect((await service.collectProjectMemberUserIds([project, null, undefined])).sort()).toEqual([owner, admin, member].sort())
    expect(await service.collectProjectMemberUserIds([null])).toEqual([])
  })

  it('adds, renames, moves and removes a column, and sends its tasks back to the Inbox', async () => {
    const service = await import('@/lib/projects-service')
    const owner = await person('columns')
    const project = await projectOf(owner)
    const [list, elsewhere] = [await listOf(owner, inThe(project)), await listOf(owner)]
    const names = async () =>
      ((await prisma.project.findUniqueOrThrow({ where: { id: project } })).customStates as Array<{ name: string; order: number }>)
        .toSorted((a, b) => a.order - b.order).map(state => state.name)
    const roleOf = (result: object) => (result as { state: { role: string } }).state.role

    const review = roleOf(await service.addUserStatus(owner, 'Review', project))
    const later = roleOf(await service.addUserStatus(owner, 'Later', project))
    expect(await service.addUserStatus(owner, 'Later', project)).toMatchObject({ error: 'duplicate' })
    await service.renameUserStatus(owner, review, 'Checking', project)
    await service.reorderUserStatus(owner, later, 'up', project)
    expect(await names()).toEqual(['Later', 'Checking'])

    const task = async (listId: string, lane: object) =>
      (await prisma.task.create({ data: buildTaskCreate(owner, listId, { title: `${prefix} lane`, ...lane }) })).id
    const open = await task(list, { statusRole: review })
    const done = await task(list, { completed: true, statusRoleBeforeDone: review })
    const other = await task(list, { statusRole: later })
    const outside = await task(elsewhere, { statusRole: review })
    await service.removeUserStatus(owner, review, project)
    const lanes = async (id: string) => prisma.task.findUniqueOrThrow({ where: { id }, select: { statusRole: true, statusRoleBeforeDone: true } })
    expect(await Promise.all([open, done, other, outside].map(lanes))).toMatchObject([
      { statusRole: null }, { statusRoleBeforeDone: null }, { statusRole: later }, { statusRole: review },
    ])
    expect(await names()).toEqual(['Later'])
    expect(await service.removeUserStatus(owner, review, 'no-such-project')).toMatchObject({ error: 'not_found' })
  })
})

describe('the checks before a seat changes (ADEV-1770)', () => {
  it('count the owner as an admin, and load the roster with no private columns', async () => {
    const { isLastAdminInList, loadListWithMembers } = await import('@/lib/list-member-operations')
    const [owner, admin] = [await person('admins'), await person('admins')]
    const list = await listOf(owner)
    expect(await isLastAdminInList({ listId: list, removingAdmin: true })).toBe(true)
    await prisma.listMember.create({ data: { listId: list, userId: admin, role: 'admin' } })
    expect(await isLastAdminInList({ listId: list, removingAdmin: true })).toBe(false)
    expect(await isLastAdminInList({ listId: list, removingAdmin: false })).toBe(false)

    const PERSON = { select: { id: true, name: true, email: true, image: true, isAIAgent: true } }
    expect(wire(await loadListWithMembers(list))).toEqual(wire(await prisma.taskList.findUnique({
      where: { id: list }, include: { owner: PERSON, listMembers: { include: { user: PERSON } } },
    })))
    expect(await loadListWithMembers('no-such-list')).toBeNull()
  })

  it('refuse members on a saved filter that still holds tasks', async () => {
    const { assertSavedFilterHoldsNoTasks } = await import('@/services/list-member.service')
    const owner = await person('filters')
    const [empty, full, ordinary] = [await listOf(owner, { isVirtual: true }), await listOf(owner, { isVirtual: true }), await listOf(owner)]
    for (const list of [full, ordinary]) await prisma.task.create({ data: buildTaskCreate(owner, list, { title: `${prefix} held` }) })
    await expect(assertSavedFilterHoldsNoTasks(empty)).resolves.toBeUndefined()
    await expect(assertSavedFilterHoldsNoTasks(ordinary)).resolves.toBeUndefined()
    await expect(assertSavedFilterHoldsNoTasks(full)).rejects.toMatchObject({ code: 'SAVED_FILTER_HOLDS_TASKS' })
  })
})
