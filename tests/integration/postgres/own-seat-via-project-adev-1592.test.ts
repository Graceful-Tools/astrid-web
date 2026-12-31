/**
 * ADEV-1592: somebody who manages a list only through its project may not give themselves a seat of
 * their own on it. With one they could take the list out of the project, which row M6 of
 * docs/specs/PROJECT_MEMBERSHIP.md refuses them, and end everybody else's access to it.
 *
 * Real rows and the real routes, over v1, the legacy members route and MCP.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { customAgentEmail } from '@/lib/brand/agent-emails'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

const caller = vi.hoisted(() => ({ userId: '', email: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.userId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: caller.userId, email: caller.email, name: null, isAIAgent: false },
  })),
}))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.userId, email: caller.email, name: null } })),
}))
vi.mock('@/lib/email', () => ({ sendListInvitationEmail: vi.fn(async () => {}) }))

interface Person { id: string; email: string }
interface Answer { ok: boolean; status?: number; code?: string; error?: string }
type Handler = (req: NextRequest, context: never) => Promise<Response>

let prisma: PrismaClient
const prefix = runPrefix('own-seat')
const PEOPLE = ['projectOwner', 'projectAdmin', 'otherProjectAdmin', 'listOwner', 'listAdmin', 'outsider'] as const
const people = {} as Record<(typeof PEOPLE)[number] | 'adminsAgent', Person>
let listId = ''
let projectId = ''

async function call(as: Person, handler: unknown, method: string, params: Record<string, string>, body: unknown = {}): Promise<Answer> {
  caller.userId = as.id
  caller.email = as.email
  const res = await (handler as Handler)(new NextRequest('http://localhost/x', {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve(params) } as never)
  const answer = (await res.json()) as { code?: string; error?: string }
  return { ok: res.status === 200, status: res.status, code: answer.code, error: answer.error }
}
const viaMcp = (run: Promise<unknown>): Promise<Answer> =>
  run.then(() => ({ ok: true }), (error: Error) => ({ ok: false, error: error.message }))

interface Transport {
  add(as: Person, who: Person, role: string): Promise<Answer>
  setRole(as: Person, who: Person, role: string): Promise<Answer>
}
const transports: Record<'v1' | 'legacy' | 'MCP', Transport> = {
  v1: {
    add: async (as, who, role) => {
      const { POST } = await import('@/app/api/v1/lists/[id]/members/route')
      return call(as, POST, 'POST', { id: listId }, { email: who.email, role })
    },
    setRole: async (as, who, role) => {
      const { PUT } = await import('@/app/api/v1/lists/[id]/members/[userId]/route')
      return call(as, PUT, 'PUT', { id: listId, userId: who.id }, { role })
    },
  },
  legacy: {
    add: async (as, who, role) => {
      const { POST } = await import('@/app/api/lists/[id]/members/route')
      return call(as, POST, 'POST', { id: listId }, { email: who.email, role })
    },
    setRole: async (as, who, role) => {
      const { PATCH } = await import('@/app/api/lists/[id]/members/route')
      return call(as, PATCH, 'PATCH', { id: listId }, { memberId: who.id, role })
    },
  },
  MCP: {
    add: async (as, who, role) => {
      const { addListMember } = await import('@/app/api/mcp/operations/handlers/member-operations')
      return viaMcp(addListMember('', listId, who.email, role, as.id))
    },
    setRole: async (as, who, role) => {
      const { updateListMember } = await import('@/app/api/mcp/operations/handlers/member-operations')
      return viaMcp(updateListMember('', listId, who.id, role, as.id))
    },
  },
}
const TRANSPORTS = ['v1', 'legacy', 'MCP'] as const
const everyWay = (['projectOwner', 'projectAdmin'] as const).flatMap(who => TRANSPORTS.map(via => ({ who, via })))

const moveOut = async (as: Person) => {
  const { PUT } = await import('@/app/api/v1/lists/[id]/route')
  return call(as, PUT, 'PUT', { id: listId }, { projectId: null })
}
const seatOf = async (who: Person) =>
  (await prisma.listMember.findUnique({ where: { listId_userId: { listId, userId: who.id } } }))?.role ?? null
const seat = (who: Person, role: string) => prisma.listMember.create({ data: { listId, userId: who.id, role } })
const projectOfList = async () => (await prisma.taskList.findUniqueOrThrow({ where: { id: listId } })).projectId

beforeAll(async () => {
  prisma = await connectAppPrisma()
  for (const name of PEOPLE) {
    people[name] = await prisma.user.create({
      data: buildUserCreate({ email: `${prefix}-${name}@example.test`.toLowerCase(), name }),
      select: { id: true, email: true },
    })
  }
  people.adminsAgent = await prisma.user.create({
    data: {
      email: customAgentEmail(`claude-${prefix}`), name: 'agent', isAIAgent: true, aiAgentType: 'openclaw_worker',
      agentOwnerId: people.projectAdmin.id, agentKind: 'claude',
      aiAgentConfig: JSON.stringify({ registeredBy: people.projectAdmin.id }),
    },
    select: { id: true, email: true },
  })
}, 60_000)

beforeEach(async () => {
  const project = await prisma.project.create({
    data: {
      name: `${prefix} project`, color: '#3b82f6', ownerId: people.projectOwner.id,
      members: {
        create: [
          { userId: people.projectAdmin.id, role: 'admin' },
          { userId: people.otherProjectAdmin.id, role: 'admin' },
        ],
      },
    },
  })
  projectId = project.id
  const list = await prisma.taskList.create({
    data: buildListCreate(people.listOwner.id, {
      project: { connect: { id: projectId } },
      listMembers: { create: { userId: people.listAdmin.id, role: 'admin' } },
    }),
  })
  listId = list.id
})

afterAll(async () => {
  if (!prisma) return
  if (people.adminsAgent) await prisma.user.deleteMany({ where: { id: people.adminsAgent.id } })
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('ADEV-1592: managing a list only through its project gives no seat of your own', () => {
  it.each(everyWay)('the $who may not add themselves through $via, so the list stays in the project', async ({ who, via }) => {
    for (const role of ['admin', 'member']) {
      expect((await transports[via].add(people[who], people[who], role)).ok).toBe(false)
      expect(await seatOf(people[who])).toBeNull()
    }
    expect((await moveOut(people[who])).ok).toBe(false)
    expect(await projectOfList()).toBe(projectId)
  })

  it.each(everyWay)('the $who may not raise their own member seat to admin through $via', async ({ who, via }) => {
    await seat(people[who], 'member')
    expect((await transports[via].setRole(people[who], people[who], 'admin')).ok).toBe(false)
    expect(await seatOf(people[who])).toBe('member')
    expect((await moveOut(people[who])).ok).toBe(false)
    expect(await projectOfList()).toBe(projectId)
  })

  it('says why, with a code', async () => {
    const refused = { status: 403, code: 'OWN_SEAT_VIA_PROJECT' }
    expect(await transports.v1.add(people.projectAdmin, people.projectAdmin, 'admin')).toMatchObject(refused)
    await seat(people.projectAdmin, 'member')
    expect(await transports.v1.setRole(people.projectAdmin, people.projectAdmin, 'admin')).toMatchObject(refused)
  })

  it('may not invite themselves, nor accept an invitation they sent themselves', async () => {
    const { POST: invite } = await import('@/app/api/v1/lists/[id]/invite/route')
    const body = { email: people.projectAdmin.email, role: 'member' }
    expect(await call(people.projectAdmin, invite, 'POST', { id: listId }, body)).toMatchObject({ status: 403 })
    expect(await prisma.invitation.count({ where: { listId } })).toBe(0)

    const token = `${prefix}-${listId}`
    await prisma.invitation.create({
      data: {
        type: 'LIST_SHARING', listId, email: people.projectAdmin.email, token, role: 'admin',
        senderId: people.projectAdmin.id, expiresAt: new Date(Date.now() + 60_000),
      },
    })
    const { POST: accept } = await import('@/app/api/invitations/[token]/route')
    expect(await call(people.projectAdmin, accept, 'POST', { token })).toMatchObject({ status: 403 })
    expect(await seatOf(people.projectAdmin)).toBeNull()
  })

  it.each(['v1', 'MCP'] as const)('may not make their own agent an admin through %s, which could then add them', async via => {
    const { projectAdmin, adminsAgent } = people
    expect((await transports[via].add(projectAdmin, adminsAgent, 'admin')).ok).toBe(false)
    expect(await seatOf(adminsAgent)).toBeNull()

    expect(await transports[via].add(projectAdmin, adminsAgent, 'member')).toMatchObject({ ok: true })
    expect((await transports[via].setRole(projectAdmin, adminsAgent, 'admin')).ok).toBe(false)
    expect(await seatOf(adminsAgent)).toBe('member')
  })
})

describe('ADEV-1592: what keeps working', () => {
  const givers = (['listOwner', 'listAdmin'] as const).flatMap(giver => TRANSPORTS.map(via => ({ giver, via })))
  it.each(givers)('the $giver gives a project admin an admin seat through $via, and they may then move the list', async ({ giver, via }) => {
    expect(await transports[via].add(people[giver], people.projectAdmin, 'member')).toMatchObject({ ok: true })
    expect(await transports[via].setRole(people[giver], people.projectAdmin, 'admin')).toMatchObject({ ok: true })
    expect(await moveOut(people.projectAdmin)).toMatchObject({ ok: true })
    expect(await projectOfList()).toBeNull()
  })

  // Not legacy: until PR #1732 that route does not take a project admin for a manager at all.
  it.each(['v1', 'MCP'] as const)('a project admin still manages other people through %s', async via => {
    expect(await transports[via].add(people.projectAdmin, people.outsider, 'member')).toMatchObject({ ok: true })
    expect(await transports[via].setRole(people.projectAdmin, people.outsider, 'admin')).toMatchObject({ ok: true })
    expect(await seatOf(people.outsider)).toBe('admin')
  })

  it('two project admins together can do it: a recorded choice (PROJECT_MEMBERSHIP.md, R4)', async () => {
    const { projectAdmin, otherProjectAdmin } = people
    expect(await transports.v1.add(otherProjectAdmin, projectAdmin, 'admin')).toMatchObject({ ok: true })
    expect(await moveOut(projectAdmin)).toMatchObject({ ok: true })
  })
})
