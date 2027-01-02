import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'
import { createPeople, createProject, PEOPLE, type World } from './support/project-people'

/**
 * ADEV-1771: favourites, a project board's saved rows, lists reached through a project, list
 * invitations and unassigning a list that goes public, on real rows. Written and passing on Prisma 7,
 * then kept unchanged while the queries moved to Prisma 8. Rows are seeded and read back with
 * Prisma 7.
 */
const caller = vi.hoisted(() => ({ id: '' }))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => (caller.id ? { user: { id: caller.id, email: 'caller@example.test', name: 'Caller' } } : null)),
}))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.id, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: caller.id, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))
const sent = vi.hoisted(() => vi.fn())
vi.mock('@/lib/email', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/email')>()),
  sendListInvitationEmail: sent,
}))
vi.mock('@/lib/rate-limiter', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/rate-limiter')>()),
  inviteRateLimiter: { checkRateLimitByKeyAsync: vi.fn(async () => ({ allowed: true, resetTime: 0 })) },
}))

const prefix = runPrefix('list-reads').toLowerCase()
const MISSING = 'no-such-row'
let prisma: PrismaClient
let world: World
let id: Record<string, string>

const newList = async (ownerId: string, overrides: Parameters<typeof buildListCreate>[1] = {}) =>
  (await prisma.taskList.create({ data: buildListCreate(ownerId, overrides) })).id

beforeAll(async () => {
  prisma = await connectAppPrisma()
  const people = await createPeople(prisma, prefix)
  world = await createProject(prisma, people, `${prefix} project`)
  id = Object.fromEntries(Object.entries(people).map(([name, person]) => [name, person.id]))
}, 60_000)

beforeEach(() => {
  sent.mockReset()
  caller.id = ''
})

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('favourites (ADEV-1771)', () => {
  const load = async () => ({ ...(await import('@/lib/list-favorite')), ...(await import('@/lib/favorites')) })
  const stored = (userId: string) =>
    prisma.userListFavorite.findMany({ where: { userId }, orderBy: { favoriteOrder: 'asc' }, select: { listId: true, favoriteOrder: true } })

  it('are for the people on the list, by a seat or its project, and for nobody else', async () => {
    const { setListFavorite } = await load()
    for (const name of PEOPLE) {
      const result = await setListFavorite({ userId: id[name], listId: world.L1, isFavorite: true })
      expect(result.ok, name).toBe(name !== 'X')
      if (!result.ok) expect(result.status).toBe(404)
    }
    expect(await stored(id.X)).toEqual([])
    // A public list is not one they are on.
    expect(await setListFavorite({ userId: id.X, listId: world.L3, isFavorite: true })).toMatchObject({ ok: false, status: 404 })
    expect(await setListFavorite({ userId: id.LO, listId: MISSING, isFavorite: true })).toMatchObject({ ok: false, status: 404 })
  })

  it('are numbered in the order added, and removing one leaves the others and other people alone', async () => {
    const { setListFavorite } = await load()
    await prisma.userListFavorite.deleteMany({ where: { userId: { in: [id.PO, id.PA] } } })
    for (const listId of [world.L1, world.L2, world.L3]) await setListFavorite({ userId: id.PO, listId, isFavorite: true })
    await setListFavorite({ userId: id.PA, listId: world.L1, isFavorite: true })
    await setListFavorite({ userId: id.PO, listId: world.L1, isFavorite: true })
    expect(await stored(id.PO)).toEqual([
      { listId: world.L2, favoriteOrder: 2 }, { listId: world.L3, favoriteOrder: 3 }, { listId: world.L1, favoriteOrder: 4 },
    ])
    for (let twice = 0; twice < 2; twice++) await setListFavorite({ userId: id.PO, listId: world.L1, isFavorite: false })
    expect((await stored(id.PO)).map(row => row.listId)).toEqual([world.L2, world.L3])
    expect((await stored(id.PA)).map(row => row.listId)).toEqual([world.L1])
  })

  it('answer with the list, its people without private columns, and its default assignee', async () => {
    const { setListFavorite, hydrateListFavorites, hydrateSingleListFavorite } = await load()
    const withDefault = await newList(id.LO, { defaultAssigneeId: id.LM, listMembers: { create: [{ userId: id.LM, role: 'member' }] } })
    const unassigned = await newList(id.LO, { defaultAssigneeId: 'unassigned' })
    const result = await setListFavorite({ userId: id.LO, listId: withDefault, isFavorite: true })
    if (!result.ok) throw new Error(result.error)
    const list = result.list as any
    const person = (name: string) => ({ id: id[name], name, email: world.people[name as 'LO'].email, image: null, isAIAgent: false })
    expect(list).toMatchObject({ id: withDefault, isFavorite: true })
    expect(list.owner).toEqual(person('LO'))
    expect(list.defaultAssignee).toEqual(person('LM'))
    expect(list.listMembers).toHaveLength(1)
    expect(list.listMembers[0]).toMatchObject({ listId: withDefault, userId: id.LM, role: 'member' })
    expect(list.listMembers[0].user).toEqual(person('LM'))
    const columns = Object.keys(await prisma.taskList.findUniqueOrThrow({ where: { id: withDefault } }))
    expect(Object.keys(list)).toEqual(expect.arrayContaining(columns))

    const plain = await setListFavorite({ userId: id.LO, listId: unassigned, isFavorite: false })
    expect(plain).toMatchObject({ ok: true, list: { isFavorite: false, favoriteOrder: null, defaultAssignee: null } })

    const rows = [{ id: withDefault }, { id: unassigned }] as Array<{ id: string; isFavorite?: boolean; favoriteOrder?: number | null }>
    await hydrateListFavorites(rows, id.LO)
    expect(rows).toMatchObject([{ isFavorite: true, favoriteOrder: expect.any(Number) }, { isFavorite: false, favoriteOrder: null }])
    expect(await hydrateSingleListFavorite({ id: withDefault }, id.LM)).toMatchObject({ isFavorite: false, favoriteOrder: null })
  })
})

describe("a project board's saved rows (ADEV-1771)", () => {
  const load = () => import('@/lib/project-board-view')

  it('are kept per person, in the order chosen, and a part left out stays as saved', async () => {
    const { readProjectBoardRows, saveProjectBoardRows } = await load()
    expect(await readProjectBoardRows(id.PA, world.projectId)).toMatchObject({ listIds: null, view: { viewMode: null } })
    expect(await saveProjectBoardRows(id.PA, world.projectId, undefined, { sortBy: 'priority' })).toMatchObject({ listIds: null, view: { sortBy: 'priority' } })
    expect(await saveProjectBoardRows(id.PA, world.projectId, [world.L2, world.L1])).toMatchObject({ listIds: [world.L2, world.L1], view: { sortBy: 'priority' } })
    expect(await saveProjectBoardRows(id.PA, world.projectId, undefined, { sortBy: null, defaultListId: world.L1 })).toMatchObject({
      listIds: [world.L2, world.L1], view: { sortBy: null, defaultListId: world.L1 },
    })
    expect(await readProjectBoardRows(id.PA, world.projectId)).toMatchObject({ listIds: [world.L2, world.L1], view: { defaultListId: world.L1 } })
    expect(await readProjectBoardRows(id.PM, world.projectId)).toMatchObject({ listIds: null })
    expect(await saveProjectBoardRows(id.PA, world.projectId, [])).toMatchObject({ listIds: [] })
    expect(await prisma.projectBoardView.count({ where: { projectId: world.projectId, userId: id.PA } })).toBe(1)
  })

  it('never hold or show a list the person cannot see', async () => {
    const { readProjectBoardRows, saveProjectBoardRows } = await load()
    expect(await saveProjectBoardRows(id.PM, world.projectId, [world.L1, world.L9])).toEqual({ error: 'unreadable', listIds: [world.L9] })
    expect(await prisma.projectBoardView.count({ where: { projectId: world.projectId, userId: id.PM } })).toBe(0)
    await prisma.projectBoardView.create({
      data: { userId: id.PM, projectId: world.projectId, listIds: [world.L9, world.L1, MISSING], rowsSaved: true, defaultListId: world.L9 },
    })
    expect(await readProjectBoardRows(id.PM, world.projectId)).toMatchObject({ listIds: [world.L1], view: { defaultListId: null } })
  })

  it('are refused to somebody outside the project', async () => {
    const { readProjectBoardRows, saveProjectBoardRows } = await load()
    expect(await readProjectBoardRows(id.X, world.projectId)).toEqual({ error: 'forbidden' })
    expect(await saveProjectBoardRows(id.LM, world.projectId, [])).toEqual({ error: 'forbidden' })
    expect(await readProjectBoardRows(id.PO, MISSING)).toEqual({ error: 'not_found' })
  })
})

describe('lists reached only through a project (ADEV-1771)', () => {
  it('leave out the ones they own or have a seat on', async () => {
    const { listsReachedThroughProjects } = await import('@/lib/project-list-memberships')
    const reached = async (name: string) =>
      (await listsReachedThroughProjects(id[name])).map(({ list, role, joinedAt }) => ({ id: list.id, role, joinedAt }))
    const at = (listId: string, role: string) => ({ id: listId, role, joinedAt: null })
    expect(await reached('PA')).toEqual([at(world.L1, 'admin'), at(world.L2, 'admin'), at(world.L3, 'admin')])
    expect(await reached('PM')).toEqual([at(world.L1, 'member'), at(world.L2, 'member'), at(world.L3, 'member')])
    expect(await reached('PMLA')).toEqual([at(world.L2, 'member'), at(world.L3, 'member')])
    expect(await reached('PO')).toEqual([at(world.L1, 'admin')])
    for (const name of ['LO', 'LM', 'X']) expect(await reached(name), name).toEqual([])
    expect(Object.keys((await listsReachedThroughProjects(id.PA))[0].list).sort()).toEqual(['id', 'name', 'ownerId'])
  })
})

describe('inviting somebody to a list (ADEV-1771)', () => {
  const invite = async (inviter: string, listId: string, email: string, role = 'member', message?: string) =>
    (await import('@/lib/list-invite')).inviteToList({
      listId, inviter: { id: id[inviter], email: world.people[inviter as 'LO'].email, name: inviter }, email, role, ...(message ? { message } : {}),
    })
  const pending = (email: string) => prisma.invitation.findMany({ where: { email } })

  it('writes one pending invitation, and links it to an account only when its address is proven', async () => {
    const fresh = `${prefix}-fresh@example.test`
    expect(await invite('LO', world.L1, fresh, 'admin', 'Join us')).toMatchObject({ ok: true, invitation: { email: fresh, role: 'admin', type: 'LIST_SHARING' } })
    const [row] = await pending(fresh)
    expect(row).toMatchObject({ listId: world.L1, senderId: id.LO, receiverId: null, message: 'Join us', status: 'PENDING', role: 'admin', taskId: null })
    expect(row.token).toMatch(/^inv_[0-9a-f]{32}$/)
    // Seven days, give or take the moment between the two dates.
    expect(Math.round((row.expiresAt.getTime() - row.createdAt.getTime()) / 86_400_000)).toBe(7)
    expect(sent.mock.calls[0][0]).toMatchObject({ to: fresh, listName: 'Design', role: 'manager', message: 'Join us' })
    expect(await invite('LO', world.L1, fresh)).toMatchObject({ ok: false, status: 400, error: 'Invitation already pending for this user' })
    // The same address on another list is another invitation.
    expect(await invite('LO', world.L9, fresh)).toMatchObject({ ok: true })

    for (const proven of [true, false]) {
      const email = `${prefix}-account-${proven}@example.test`
      const user = await prisma.user.create({ data: buildUserCreate({ email, emailVerified: proven ? new Date() : null }) })
      expect(await invite('LO', world.L1, email)).toMatchObject({ ok: true })
      expect((await pending(email))[0].receiverId).toBe(proven ? user.id : null)
    }
  })

  it('is for those who manage the members, and not for somebody already there', async () => {
    const email = `${prefix}-nobody@example.test`
    for (const name of ['LM', 'LV', 'PM', 'X']) expect(await invite(name, world.L1, email), name).toMatchObject({ ok: false, status: 403 })
    for (const name of ['LM', 'LO']) {
      expect(await invite('LO', world.L1, world.people[name as 'LO'].email), name).toMatchObject({ ok: false, status: 400, error: 'User is already a member of this list' })
    }
    expect(await invite('LO', MISSING, email)).toMatchObject({ ok: false, status: 404 })
    expect(await pending(email)).toEqual([])
    // A project admin manages the list's people, and may not give themselves a seat (ADEV-1592).
    expect(await invite('PA', world.L1, world.people.PA.email)).toMatchObject({ ok: false, status: 403 })
    expect(await invite('PA', world.L1, email)).toMatchObject({ ok: true })
  })
})

describe('the invitations of a list (ADEV-1771)', () => {
  let listId = ''
  const params = () => ({ params: Promise.resolve({ id: listId }) }) as never
  const at = (path: string, method = 'GET', body?: object) =>
    new NextRequest(`http://localhost${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })

  beforeAll(async () => {
    listId = await newList(id.LO, {
      listMembers: { create: [{ userId: id.LA, role: 'admin' }, { userId: id.LM, role: 'member' }] },
    })
    const soon = new Date(Date.now() + 86_400_000)
    const row = (email: string, age: number, overrides = {}) => ({
      email: `${prefix}-${email}@example.test`, token: `${prefix}-${email}`, type: 'LIST_SHARING' as const, role: 'member', listId,
      senderId: id.LA, expiresAt: soon, createdAt: new Date(Date.now() - age * 60_000), ...overrides,
    })
    await prisma.invitation.createMany({
      data: [
        row('older', 20, { message: 'Hello' }), row('newer', 10),
        row('expired', 5, { expiresAt: new Date(0) }), row('declined', 5, { status: 'DECLINED' }),
        row('for-a-task', 5, { type: 'TASK_ASSIGNMENT' }), row('elsewhere', 5, { listId: world.L9 }),
      ],
    })
  })

  it('GET /api/lists/:id/invites shows the pending ones, newest first, without their links', async () => {
    const { GET } = await import('@/app/api/lists/[id]/invites/route')
    caller.id = id.LO
    const response = await GET(at('/x'), params())
    expect(response.status).toBe(200)
    const { invites } = await response.json()
    expect(invites.map((invite: { email: string }) => invite.email)).toEqual([`${prefix}-newer@example.test`, `${prefix}-older@example.test`])
    expect(invites[1]).toEqual({
      id: expect.any(String), email: `${prefix}-older@example.test`, role: 'member', message: 'Hello',
      createdAt: expect.stringMatching(/Z$/), expiresAt: expect.stringMatching(/Z$/),
      sender: { id: id.LA, name: 'LA', email: world.people.LA.email },
    })
    caller.id = id.X
    expect((await GET(at('/x'), params())).status).toBe(403)
    caller.id = ''
    expect((await GET(at('/x'), params())).status).toBe(401)
    caller.id = id.LO
    expect((await GET(at('/x'), { params: Promise.resolve({ id: MISSING }) } as never)).status).toBe(404)
  })

  it('/api/v1/lists/:id/invitations reads, changes and cancels them for an admin', async () => {
    const { GET, PUT, DELETE } = await import('@/app/api/v1/lists/[id]/invitations/route')
    const email = `${prefix}-listinvite@example.test`
    const invite = (address: string, age: number) => prisma.listInvite.create({
      data: { listId, email: address, token: `${prefix}-${address}`, role: 'member', createdBy: id.LA, createdAt: new Date(Date.now() - age * 60_000) },
    })
    await invite(email, 20)
    await invite(`${prefix}-second@example.test`, 10)
    // Somebody who has since joined is no longer invited.
    await invite(world.people.LM.email, 5)

    caller.id = id.LA
    const read = async () => (await (await GET(at('/x'), params())).json()).invitations
    expect((await read()).map((row: { email: string }) => row.email)).toEqual([`${prefix}-second@example.test`, email])
    expect((await read())[1]).toEqual({
      id: expect.any(String), email, role: 'member', createdAt: expect.stringMatching(/Z$/),
      createdBy: { id: id.LA, name: 'LA', email: world.people.LA.email },
    })
    expect((await PUT(at('/x', 'PUT', { email: email.toUpperCase(), role: 'admin' }), params())).status).toBe(200)
    expect((await read()).map((row: { role: string }) => row.role)).toEqual(['member', 'admin'])
    expect((await PUT(at('/x', 'PUT', { email: 'nobody@example.test', role: 'admin' }), params())).status).toBe(404)

    caller.id = id.LM
    for (const response of [
      await GET(at('/x'), params()), await PUT(at('/x', 'PUT', { email, role: 'member' }), params()), await DELETE(at('/x', 'DELETE', { email }), params()),
    ]) expect(response.status).toBe(403)

    caller.id = id.LA
    expect((await DELETE(at('/x', 'DELETE', { email }), params())).status).toBe(200)
    expect((await DELETE(at('/x', 'DELETE', { email }), params())).status).toBe(404)
    expect((await read()).map((row: { email: string }) => row.email)).toEqual([`${prefix}-second@example.test`])
    expect((await GET(at('/x'), { params: Promise.resolve({ id: MISSING }) } as never)).status).toBe(404)
  })
})

describe('a list that goes public (ADEV-1771)', () => {
  it('drops the assignee of every task on it, and of no other', async () => {
    const { unassignTasksOnListGoingPublic } = await import('@/services/list-public-unassign')
    const [going, other] = [await newList(id.LO), await newList(id.LO)]
    const task = async (listId: string, assigneeId: string | null) =>
      (await prisma.task.create({ data: buildTaskCreate(id.LO, listId, { title: `${prefix} task`, ...(assigneeId ? { assignee: { connect: { id: assigneeId } } } : {}) }) })).id
    const mine = await task(going, id.LO)
    await task(going, null)
    const elsewhere = await task(other, id.LO)
    expect(await unassignTasksOnListGoingPublic({ listId: going, actorId: id.LO })).toEqual({ unassigned: 1, failed: 0 })
    const assignee = async (taskId: string) => (await prisma.task.findUniqueOrThrow({ where: { id: taskId } })).assigneeId
    expect(await assignee(mine)).toBeNull()
    expect(await assignee(elsewhere)).toBe(id.LO)
  })
})
