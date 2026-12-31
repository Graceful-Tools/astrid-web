import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1469: the same list change, made through PUT/DELETE /api/v1/lists/:id and through the MCP
 * handlers, leaves the same rows, clears the same caches and tells the same people, once each.
 * Real rows; only authentication, the live stream and the cache are watched from outside.
 */
const caller = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.userId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: caller.userId, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.userId, email: 'caller@example.test', name: 'Caller' } })),
}))
vi.mock('@/lib/project-mode', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/project-mode')>()),
  projectModeGate: vi.fn(async () => null),
}))
const broadcasts = vi.hoisted(() => [] as Array<{ userIds: string[]; event: { type: string; data: any } }>)
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: vi.fn(async (userIds: string[], event: { type: string; data: any }) => {
    broadcasts.push({ userIds: [...userIds], event })
  }),
}))

let prisma: PrismaClient
let route: typeof import('@/app/api/v1/lists/[id]/route')
let mcp: typeof import('@/app/api/mcp/operations/handlers/list-operations')
const prefix = runPrefix('list-parity')

const people = {} as Record<'owner' | 'admin' | 'member' | 'projectMember' | 'stranger', string>
const clearedUsers = vi.fn(async (_userId: string) => {})
const clearedPatterns = vi.fn(async (_pattern: string) => {})

type Change = Record<string, unknown>
interface Transport {
  update(listId: string, change: Change, as: string): Promise<{ ok: boolean; error?: string }>
  remove(listId: string, as: string): Promise<{ ok: boolean; error?: string }>
}

const viaRest = async (method: 'PUT' | 'DELETE', listId: string, as: string, body?: Change) => {
  caller.userId = as
  const req = new NextRequest(`http://localhost/api/v1/lists/${listId}`, {
    method,
    ...(body ? { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
  })
  const res = await route[method](req, { params: Promise.resolve({ id: listId }) } as never)
  return { ok: res.status === 200, error: ((await res.json()) as { error?: string }).error }
}
const viaMcp = (run: Promise<unknown>) =>
  run.then(() => ({ ok: true }), (error: Error) => ({ ok: false, error: error.message }))

const transports: Record<'REST' | 'MCP', Transport> = {
  REST: {
    update: (listId, change, as) => viaRest('PUT', listId, as, change),
    remove: (listId, as) => viaRest('DELETE', listId, as),
  },
  MCP: {
    update: (listId, change, as) => viaMcp(mcp.updateList('', listId, change, as)),
    remove: (listId, as) => viaMcp(mcp.deleteList('', listId, as)),
  },
}
const TRANSPORTS = ['REST', 'MCP'] as const

beforeAll(async () => {
  prisma = await connectAppPrisma()
  route = await import('@/app/api/v1/lists/[id]/route')
  mcp = await import('@/app/api/mcp/operations/handlers/list-operations')
  const { RedisCache } = await import('@/lib/redis')
  vi.spyOn(RedisCache.invalidate, 'userListsAllVersions').mockImplementation(clearedUsers)
  vi.spyOn(RedisCache, 'delPattern').mockImplementation(clearedPatterns as never)
  for (const role of ['owner', 'admin', 'member', 'projectMember', 'stranger'] as const) {
    people[role] = (await prisma.user.create({
      data: buildUserCreate({ email: `${prefix}-${role}@example.test`, name: role }),
    })).id
  }
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await prisma.deletionLog.deleteMany({ where: { audienceIds: { has: people.owner } } })
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

/** A list in a project, with an admin, a member and one assigned task. */
async function seed(data: Change = {}) {
  const project = await prisma.project.create({
    data: {
      name: `${prefix} project`,
      color: '#3b82f6',
      ownerId: people.owner,
      members: { create: { userId: people.projectMember, role: 'member' } },
    },
  })
  const list = await prisma.taskList.create({
    data: buildListCreate(people.owner, {
      name: 'Before',
      project: { connect: { id: project.id } },
      listMembers: { create: [{ userId: people.admin, role: 'admin' }, { userId: people.member, role: 'member' }] },
      ...data,
    }),
  })
  const task = await prisma.task.create({
    data: buildTaskCreate(people.owner, list.id, {
      title: `${prefix} task`, isPrivate: false, assignee: { connect: { id: people.member } },
    }),
  })
  broadcasts.length = 0
  clearedUsers.mockClear()
  clearedPatterns.mockClear()
  return { listId: list.id, taskId: task.id }
}

const listEvents = () => broadcasts.filter(({ event }) => event.type.startsWith('list_'))
/** Who heard a list event, one entry per time they heard it. */
const heard = () => listEvents().flatMap(({ userIds }) => userIds).sort()
const clearedFor = () => clearedUsers.mock.calls.map(([userId]) => userId)

interface Operation {
  name: string
  before?: Change
  change: Change | 'delete'
  data: Change | null
  event: 'list_updated' | 'list_deleted'
  publicPagesCleared: number
  assigneeKept?: boolean
}
const operations: Operation[] = [
  { name: 'rename', change: { name: 'After' }, data: { name: 'After', privacy: 'PRIVATE' }, event: 'list_updated', publicPagesCleared: 0, assigneeKept: true },
  { name: 'private to public', change: { privacy: 'PUBLIC' }, data: { name: 'Before', privacy: 'PUBLIC' }, event: 'list_updated', publicPagesCleared: 1, assigneeKept: false },
  { name: 'public to private', before: { privacy: 'PUBLIC' }, change: { privacy: 'PRIVATE' }, data: { name: 'Before', privacy: 'PRIVATE' }, event: 'list_updated', publicPagesCleared: 1, assigneeKept: true },
  { name: 'delete a private list', change: 'delete', data: null, event: 'list_deleted', publicPagesCleared: 0 },
  { name: 'delete a public list', before: { privacy: 'PUBLIC' }, change: 'delete', data: null, event: 'list_deleted', publicPagesCleared: 1 },
]
const table = operations.flatMap(operation => TRANSPORTS.map(via => ({ ...operation, via })))

describe('a list change is the same through REST and MCP (ADEV-1469)', () => {
  it.each(table)('$name through $via', async ({ via, before, change, data, event, publicPagesCleared, assigneeKept }) => {
    const { listId, taskId } = await seed(before)

    const result = change === 'delete'
      ? await transports[via].remove(listId, people.owner)
      : await transports[via].update(listId, change, people.owner)
    expect(result).toMatchObject({ ok: true })

    // Data
    const row = await prisma.taskList.findUnique({ where: { id: listId } })
    if (data) expect(row).toMatchObject(data)
    else expect(row).toBeNull()
    if (assigneeKept !== undefined) {
      const task = await prisma.task.findUniqueOrThrow({ where: { id: taskId } })
      expect(task.assigneeId).toBe(assigneeKept ? people.member : null)
    }
    const tombstones = await prisma.deletionLog.findMany({ where: { entity: 'list', entityId: listId } })
    expect(tombstones.map(t => [...t.audienceIds].sort())).toEqual(
      change === 'delete' ? [[people.owner, people.admin, people.member, people.projectMember].sort()] : [],
    )

    // Notifications: everyone else on the list, its project's people included (ADEV-1580), once each
    expect(new Set(listEvents().map(b => b.event.type))).toEqual(new Set([event]))
    expect(heard()).toEqual([people.admin, people.member, people.projectMember].sort())
    for (const { event: sent } of listEvents()) {
      expect(sent.data.id).toBe(listId)
      if (change === 'delete') expect(sent.data.listId).toBe(listId)
    }

    // Caches. A list going public also unassigns tasks, which clears the lists of the people on
    // them, so only that row may name somebody twice.
    const expected = [people.owner, people.admin, people.member, people.projectMember].sort()
    if (assigneeKept === false) expect([...new Set(clearedFor())].sort()).toEqual(expected)
    else expect(clearedFor().sort()).toEqual(expected)
    expect(clearedPatterns.mock.calls.filter(([p]) => p === 'public_lists:*')).toHaveLength(publicPagesCleared)
  })
})

describe('both refuse the same changes (ADEV-1469)', () => {
  beforeEach(() => { broadcasts.length = 0 })

  const refusals = (['member', 'stranger'] as const).flatMap(role => TRANSPORTS.map(via => ({ role, via })))
  it.each(refusals)('a $role may not rename, publish or delete through $via', async ({ role, via }) => {
    const { listId } = await seed()
    for (const change of [{ name: 'Taken' }, { privacy: 'PUBLIC' }]) {
      expect((await transports[via].update(listId, change, people[role])).ok).toBe(false)
    }
    expect((await transports[via].remove(listId, people[role])).ok).toBe(false)

    expect(await prisma.taskList.findUnique({ where: { id: listId } })).toMatchObject({ name: 'Before', privacy: 'PRIVATE' })
    expect(listEvents()).toEqual([])
    expect(clearedUsers).not.toHaveBeenCalled()
  })

  it.each(TRANSPORTS)('an admin who is not the owner may not delete through %s', async via => {
    const { listId } = await seed()
    expect((await transports[via].remove(listId, people.admin)).ok).toBe(false)
    expect(await prisma.taskList.count({ where: { id: listId } })).toBe(1)
  })

  const invalid = [
    { name: 'a default assignee who is not on the list', change: () => ({ defaultAssigneeId: people.stranger }), error: /member of the list/ },
    { name: 'a colour that is not one', change: () => ({ color: 'tomato' }), error: /Invalid color/ },
  ].flatMap(row => TRANSPORTS.map(via => ({ ...row, via })))
  it.each(invalid)('$name through $via', async ({ via, change, error }) => {
    const { listId } = await seed()
    const result = await transports[via].update(listId, change(), people.owner)
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(error)
    expect(listEvents()).toEqual([])
  })
})

describe('a live stream that is down (ADEV-1469)', () => {
  it.each(TRANSPORTS)('does not fail a rename or a delete through %s', async via => {
    const { broadcastToUsers } = await import('@/lib/sse-utils')
    const { listId } = await seed()
    vi.mocked(broadcastToUsers).mockRejectedValueOnce(new Error('stream down'))
    expect(await transports[via].update(listId, { name: 'After' }, people.owner)).toMatchObject({ ok: true })
    vi.mocked(broadcastToUsers).mockRejectedValueOnce(new Error('stream down'))
    expect(await transports[via].remove(listId, people.owner)).toMatchObject({ ok: true })
    expect(await prisma.taskList.count({ where: { id: listId } })).toBe(0)
  })
})

describe('leaving a list nobody else is in deletes it the same way (ADEV-1469)', () => {
  it('records the deletion and clears the caches', async () => {
    const { PATCH } = await import('@/app/api/lists/[id]/members/route')
    const list = await prisma.taskList.create({ data: buildListCreate(people.owner, { privacy: 'PUBLIC' }) })
    clearedUsers.mockClear()
    clearedPatterns.mockClear()
    caller.userId = people.owner
    const res = await PATCH(new NextRequest(`http://localhost/api/lists/${list.id}/members`, {
      method: 'PATCH', body: JSON.stringify({ action: 'leave' }), headers: { 'Content-Type': 'application/json' },
    }), { params: Promise.resolve({ id: list.id }) })

    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ deleted: true })
    expect(await prisma.taskList.count({ where: { id: list.id } })).toBe(0)
    expect(await prisma.deletionLog.count({ where: { entity: 'list', entityId: list.id } })).toBe(1)
    expect(clearedFor()).toEqual([people.owner])
    expect(clearedPatterns).toHaveBeenCalledExactlyOnceWith('public_lists:*')
  })
})

describe('agent settings are stored in one form (ADEV-1469)', () => {
  it.each(TRANSPORTS)('a save of the enabled agents keeps the default agent and the opt-in through %s', async via => {
    const { listId } = await seed({
      aiAgentsEnabled: { enabledTypes: ['claude'], defaultAgentId: 'agent-1', allowMemberAssignment: true },
    })
    expect(await transports[via].update(listId, { aiAgentsEnabled: ['claude', 'codex'] }, people.owner)).toMatchObject({ ok: true })
    expect((await prisma.taskList.findUniqueOrThrow({ where: { id: listId } })).aiAgentsEnabled).toEqual({
      enabledTypes: ['claude', 'codex'], defaultAgentId: 'agent-1', allowMemberAssignment: true,
    })
  })
})

const post = async (handler: (req: NextRequest) => Promise<Response>, path: string, body: Change) => {
  caller.userId = people.owner
  const res = await handler(new NextRequest(`http://localhost${path}`, {
    method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' },
  }))
  return res.json()
}
/** Creates a list as the owner and answers its id. MCP names neither a roster nor a project. */
const creators: Record<'REST' | 'legacy REST' | 'MCP', { shared: boolean; create(change: Change): Promise<string> }> = {
  REST: {
    shared: true,
    create: async change => {
      const { POST } = await import('@/app/api/v1/lists/route')
      return (await post(req => POST(req, undefined as never) as Promise<Response>, '/api/v1/lists', change)).list.id
    },
  },
  'legacy REST': {
    shared: true,
    create: async change => {
      const { POST } = await import('@/app/api/lists/route')
      return (await post(POST, '/api/lists', change)).id
    },
  },
  MCP: { shared: false, create: async change => (await mcp.createList('', change, people.owner)).list.id },
}

describe('creating a list does the same on every route (ADEV-1479)', () => {
  const rows = (Object.keys(creators) as Array<keyof typeof creators>).flatMap(via => [
    { via, privacy: 'PRIVATE', publicPagesCleared: 0 },
    { via, privacy: 'PUBLIC', publicPagesCleared: 1 },
  ])
  it.each(rows)('a $privacy list through $via', async ({ via, privacy, publicPagesCleared }) => {
    const { shared, create } = creators[via]
    const project = await prisma.project.create({
      data: {
        name: `${prefix} new list project`, color: '#3b82f6', ownerId: people.owner,
        members: { create: { userId: people.projectMember, role: 'member' } },
      },
    })
    broadcasts.length = 0
    clearedUsers.mockClear()
    clearedPatterns.mockClear()

    const listId = await create({
      name: 'New', color: '#10b981', privacy,
      ...(shared && { memberIds: [people.admin, people.member], projectId: project.id }),
    })

    // Data
    expect(await prisma.taskList.findUnique({ where: { id: listId } })).toMatchObject({
      name: 'New', color: '#10b981', privacy, ownerId: people.owner,
    })

    // Notifications: everyone else on the list, once each, with their own view of it
    const others = shared ? [people.admin, people.member, people.projectMember].sort() : []
    expect(heard()).toEqual(others)
    for (const { event } of listEvents()) {
      expect(event).toMatchObject({ type: 'list_created', data: { id: listId, name: 'New', v1List: { id: listId } } })
    }

    // Caches
    expect(clearedFor().sort()).toEqual([people.owner, ...others].sort())
    expect(clearedPatterns.mock.calls.filter(([p]) => p === 'public_lists:*')).toHaveLength(publicPagesCleared)
  })

  it.each(['REST', 'legacy REST'] as const)('a live stream that is down does not fail it through %s', async via => {
    const { broadcastToUsers } = await import('@/lib/sse-utils')
    vi.mocked(broadcastToUsers).mockRejectedValueOnce(new Error('stream down'))
    const listId = await creators[via].create({ name: 'New', memberIds: [people.member] })
    expect(await prisma.taskList.count({ where: { id: listId } })).toBe(1)
  })

  it('MCP refuses a colour that is not one, as its update does', async () => {
    const before = await prisma.taskList.count({ where: { ownerId: people.owner } })
    await expect(mcp.createList('', { name: 'New', color: 'tomato' }, people.owner)).rejects.toThrow(/Invalid color/)
    expect(await prisma.taskList.count({ where: { ownerId: people.owner } })).toBe(before)
  })
})

describe("uploading a list's image is a list change like any other (ADEV-1479)", () => {
  const upload = async (listId: string, as: string) => {
    caller.userId = as
    const { POST } = await import('@/app/api/lists/[id]/upload-image/route')
    const form = new FormData()
    form.append('image', new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'a.png', { type: 'image/png' }))
    return POST(
      new NextRequest(`http://localhost/api/lists/${listId}/upload-image`, { method: 'POST', body: form }),
      { params: Promise.resolve({ id: listId }) },
    )
  }

  it('stores it, clears the caches and tells the others once', async () => {
    const { listId } = await seed({
      privacy: 'PUBLIC',
      defaultAssigneeId: people.member,
      listInvites: {
        create: { email: `${prefix}-invited@example.test`, token: `${prefix}-token`, role: 'member', createdBy: people.owner },
      },
    })
    const res = await upload(listId, people.admin)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body).toMatchObject({
      success: true,
      imageUrl: 'data:image/png;base64,iVBORw==',
      list: { id: listId, owner: { id: people.owner }, _count: { tasks: 1 }, defaultAssignee: { id: people.member } },
    })
    // People are named, never sent as whole account rows, and invite tokens stay on the server.
    for (const person of [body.list.owner, body.list.defaultAssignee]) expect(person).not.toHaveProperty('mcpSettings')
    expect(JSON.stringify(body)).not.toContain(`${prefix}-token`)

    expect(await prisma.taskList.findUnique({ where: { id: listId } })).toMatchObject({ imageUrl: body.imageUrl })
    expect(new Set(listEvents().map(b => b.event.type))).toEqual(new Set(['list_updated']))
    expect(heard()).toEqual([people.owner, people.member, people.projectMember].sort())
    expect(clearedFor().sort()).toEqual([people.owner, people.admin, people.member, people.projectMember].sort())
    expect(clearedPatterns.mock.calls.filter(([p]) => p === 'public_lists:*')).toHaveLength(1)
  })

  it('refuses a member who may not change the list', async () => {
    const { listId } = await seed()
    expect((await upload(listId, people.member)).status).toBe(403)
    expect(listEvents()).toEqual([])
    expect(clearedUsers).not.toHaveBeenCalled()
  })
})

describe("a member's own view stays their own (ADEV-1469)", () => {
  it.each(TRANSPORTS)('sorting through %s tells nobody and leaves the list alone', async via => {
    const { listId } = await seed({ sortBy: 'auto' })
    expect(await transports[via].update(listId, { sortBy: 'priority' }, people.member)).toMatchObject({ ok: true })
    expect(await prisma.taskList.findUnique({ where: { id: listId } })).toMatchObject({ sortBy: 'auto' })
    expect(await prisma.userListViewPreference.findMany({ where: { listId } })).toMatchObject([
      { userId: people.member, sortBy: 'priority' },
    ])
    expect(listEvents()).toEqual([])
  })
})
