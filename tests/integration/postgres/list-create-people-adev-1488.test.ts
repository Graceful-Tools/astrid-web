import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ListInvitationData } from '@/lib/email'
import { customAgentEmail } from '@/lib/brand/agent-emails'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1488: the people named when a list is created are on it. "Shared with" sends
 * `memberEmails` and a list made from a task sends `adminIds`; POST /api/v1/lists read neither and
 * still answered 201. Real rows; only sign-in, mail, the cache and the live stream are replaced.
 */
const caller = vi.hoisted(() => ({ userId: '', email: '' }))
const sendListInvitationEmail = vi.hoisted(() => vi.fn<(data: ListInvitationData) => Promise<void>>())
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.userId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: caller.userId, email: caller.email, name: 'Owner', isAIAgent: false },
  })),
}))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { id: caller.userId, email: caller.email, name: 'Owner' } })),
}))
vi.mock('@/lib/email', () => ({ sendListInvitationEmail }))
const broadcasts = vi.hoisted(() => [] as Array<{ userIds: string[]; type: string }>)
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: vi.fn(async (userIds: string[], event: { type: string }) => {
    broadcasts.push({ userIds: [...userIds], type: event.type })
  }),
}))

interface Person { id: string; email: string }
let prisma: PrismaClient
const prefix = runPrefix('list-people')
const people = {} as Record<'owner' | 'admin' | 'member' | 'friend', Person>
const clearedUsers = new Set<string>()
const agentIds: string[] = []
let acceptInvitation: typeof import('@/app/api/invitations/[token]/route').POST

const as = (person: Person) => { caller.userId = person.id; caller.email = person.email }
const newUser = (tag: string): Promise<Person> =>
  prisma.user.create({
    data: buildUserCreate({ email: `${prefix}-${tag}@example.test` }),
    select: { id: true, email: true },
  })
const post = (body?: unknown) =>
  new NextRequest('http://localhost/x', {
    method: 'POST',
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })

type Route = 'v1' | 'legacy'
const ROUTES: Route[] = ['v1', 'legacy']
async function create(route: Route, body: Record<string, unknown>) {
  as(people.owner)
  const input = post({ name: `${prefix} list`, privacy: 'PRIVATE', ...body })
  const res = route === 'v1'
    ? await (await import('@/app/api/v1/lists/route')).POST(input, { params: Promise.resolve({}) } as never)
    : await (await import('@/app/api/lists/route')).POST(input)
  const json = (await res.json()) as { list?: { id: string }; id?: string }
  return { status: res.status, listId: json.list?.id ?? json.id ?? '' }
}
const roster = async (listId: string) =>
  Object.fromEntries(
    (await prisma.listMember.findMany({ where: { listId, userId: { not: people.owner.id } } }))
      .map(member => [member.userId, member.role]),
  )
const invitationsTo = (email: string) => prisma.invitation.findMany({ where: { email } })
const ownedLists = () => prisma.taskList.count({ where: { ownerId: people.owner.id } })

beforeAll(async () => {
  vi.stubEnv('NEXTAUTH_URL', 'http://localhost:3000')
  prisma = await connectAppPrisma()
  ;({ POST: acceptInvitation } = await import('@/app/api/invitations/[token]/route'))
  const { RedisCache } = await import('@/lib/redis')
  const cleared = async (userId: string) => { clearedUsers.add(userId) }
  vi.spyOn(RedisCache.invalidate, 'userLists').mockImplementation(cleared as never)
  vi.spyOn(RedisCache.invalidate, 'userListsAllVersions').mockImplementation(cleared as never)
  for (const tag of ['owner', 'admin', 'member', 'friend'] as const) people[tag] = await newUser(tag)
}, 60_000)

afterAll(async () => {
  vi.unstubAllEnvs()
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.user.deleteMany({ where: { id: { in: agentIds } } })
  await prisma.$disconnect()
})

beforeEach(async () => {
  broadcasts.length = 0
  clearedUsers.clear()
  sendListInvitationEmail.mockReset()
  sendListInvitationEmail.mockResolvedValue(undefined)
  const { inviteRateLimiter } = await import('@/lib/rate-limiter')
  vi.spyOn(inviteRateLimiter, 'checkRateLimitByKeyAsync')
    .mockResolvedValue({ allowed: true, remaining: 1, resetTime: 0, total: 30 })
})

describe.each(ROUTES)('people named when a list is created through %s (ADEV-1488)', route => {
  it('adds the person, the admin and the member, invites the new address, and tells them', async () => {
    const newEmail = `${prefix}-new-${route}@example.test`
    const { status, listId } = await create(route, {
      adminIds: [people.admin.id, people.owner.id],
      memberIds: [people.member.id, people.admin.id],
      memberEmails: [` ${people.friend.email.toUpperCase()} `, newEmail, newEmail.toUpperCase(), people.owner.email],
    })
    expect(status).toBeLessThan(300)

    expect(await roster(listId)).toEqual({
      [people.admin.id]: 'admin', [people.member.id]: 'member', [people.friend.id]: 'member',
    })

    // Only the address with no account is invited, once.
    expect(await invitationsTo(newEmail)).toMatchObject([
      { listId, type: 'LIST_SHARING', status: 'PENDING', role: 'member', senderId: people.owner.id },
    ])
    expect(sendListInvitationEmail.mock.calls.map(([mail]) => mail.to)).toEqual([newEmail])

    const others = [people.admin.id, people.member.id, people.friend.id].sort()
    expect([...clearedUsers].sort()).toEqual([...others, people.owner.id].sort())
    const told = broadcasts.filter(sent => sent.type === 'list_created').flatMap(sent => sent.userIds)
    expect(told.filter(id => id !== people.owner.id).sort()).toEqual(others)
  })

  it('emails a link that puts the new person on the list', async () => {
    const email = `${prefix}-accepts-${route}@example.test`
    const { listId } = await create(route, { memberEmails: [email] })
    expect(sendListInvitationEmail).toHaveBeenCalledTimes(1)
    const token = new URL(sendListInvitationEmail.mock.calls[0][0].invitationUrl).pathname.split('/')[2]

    const invitee = await newUser(`accepts-${route}`)
    as(invitee)
    const res = await acceptInvitation(post(), { params: Promise.resolve({ token }) })
    expect(res.status).toBe(200)
    expect(await roster(listId)).toEqual({ [invitee.id]: 'member' })
  })

  it('keeps the list and the invitation when the mail cannot be sent', async () => {
    sendListInvitationEmail.mockRejectedValue(new Error('mail is down'))
    const email = `${prefix}-nomail-${route}@example.test`
    const { status } = await create(route, { memberEmails: [email] })
    expect(status).toBeLessThan(300)
    expect(await invitationsTo(email)).toHaveLength(1)
  })

  it('refuses somebody else\'s agent as an admin, a member or an email, and creates nothing', async () => {
    const agent = await prisma.user.create({
      data: {
        email: customAgentEmail(`claude-${prefix}-${route}`.toLowerCase()), name: 'Theirs', isAIAgent: true,
        aiAgentType: 'openclaw_worker', agentOwnerId: people.friend.id, agentKind: 'claude',
        aiAgentConfig: JSON.stringify({ registeredBy: people.friend.id }),
      },
      select: { id: true, email: true },
    })
    agentIds.push(agent.id)
    const before = await ownedLists()
    for (const body of [{ adminIds: [agent.id] }, { memberIds: [agent.id] }, { memberEmails: [agent.email.toUpperCase()] }]) {
      expect((await create(route, body)).status).toBe(403)
    }
    expect(await ownedLists()).toBe(before)
  })

  it('refuses more invitations than the hourly limit before creating anything', async () => {
    const { inviteRateLimiter } = await import('@/lib/rate-limiter')
    vi.mocked(inviteRateLimiter.checkRateLimitByKeyAsync)
      .mockResolvedValue({ allowed: false, remaining: 0, resetTime: Date.now() + 60_000, total: 30 })
    const before = await ownedLists()
    const email = `${prefix}-limited-${route}@example.test`
    expect((await create(route, { memberEmails: [email] })).status).toBe(429)
    expect(await ownedLists()).toBe(before)
    expect(await invitationsTo(email)).toEqual([])
    // People who already have an account are sent nothing, so the limit does not apply to them.
    expect((await create(route, { memberEmails: [people.friend.email] })).status).toBeLessThan(300)
  })

  it.each([{ memberEmails: 'a@example.test' }, { memberEmails: ['nobody'] }, { adminIds: [7] }, { color: 'red' }])(
    'refuses %j', async body => {
      const before = await ownedLists()
      expect((await create(route, body)).status).toBe(400)
      expect(await ownedLists()).toBe(before)
    },
  )
})
