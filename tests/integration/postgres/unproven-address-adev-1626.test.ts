/**
 * ADEV-1626: anybody can register a passkey account on any unused address, so an account does not
 * show whose the address is. Adding that address to a project or a list must email the invitation,
 * answer exactly as it does for an address nobody registered, and give the account nothing until
 * the emailed link is used. Real rows and routes; sign-in, flags, mail and live events are replaced.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'
import {
  createPeople, createProject, dispatch, request, TRANSPORTS, VIA, type Name, type Person, type World,
} from './support/project-people'

const caller = vi.hoisted(() => ({ userId: '', email: '' }))
const mails = vi.hoisted(() => [] as Array<{ to: string; invitationUrl: string }>)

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
vi.mock('@/lib/feature-flags', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/feature-flags')>()),
  isFeatureEnabled: vi.fn(async () => true),
}))
vi.mock('@/lib/email', () => {
  const send = vi.fn(async (mail: { to: string; invitationUrl: string }) => { mails.push(mail) })
  return { sendListInvitationEmail: send, sendProjectInvitationEmail: send, sendInvitationEmail: vi.fn() }
})
vi.mock('@/lib/sse-utils', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/sse-utils')>()),
  broadcastToUsers: vi.fn(async () => {}),
}))

let prisma: PrismaClient
let people: World['people']
let world: World
const prefix = runPrefix('unproven').toLowerCase()
let sequence = 0

function as(who: Name | Person) {
  const person = typeof who === 'string' ? people[who] : who
  caller.userId = person.id
  caller.email = person.email
}
const newAddress = () => `${prefix}-new-${++sequence}@example.test`
/** What passkey registration leaves behind: an account, signed in, on an address nobody proved. */
const squat = (email: string, data: object = {}): Promise<Person> =>
  prisma.user.create({ data: { ...buildUserCreate({ email }), emailVerified: null, ...data }, select: { id: true, email: true } })
const opens = async (who: Person, listId: string) => {
  as(who)
  return (await request('GET', `/api/v1/lists/${listId}`)).ok
}
const tokenSentTo = (email: string) =>
  new URL(mails.find(mail => mail.to === email)!.invitationUrl).pathname.split('/').pop()!
const accept = (token: string) => request('POST', `/api/invitations/${token}`)

const mcpAdd = async (listId: string, email: string, role = 'member') => {
  const { addListMember } = await import('@/app/api/mcp/operations/handlers/member-operations')
  return { body: await addListMember('', listId, email, role, caller.userId) }
}
const legacyAdd = async (listId: string, email: string) => {
  const { POST } = await import('@/app/api/lists/[id]/members/route')
  const answer = await POST(
    new NextRequest('http://localhost/x', { method: 'POST', body: JSON.stringify({ email }) }),
    { params: Promise.resolve({ id: listId }) },
  )
  return { body: await answer.json() }
}
const ADD_TO_LIST = {
  v1: (listId: string, email: string) => request('POST', `/api/v1/lists/${listId}/members`, { email }),
  MCP: mcpAdd,
  legacy: legacyAdd,
}
/** An answer without what differs between any two invitations. */
const comparable = (body: unknown, email: string) =>
  JSON.stringify(body, (key, value) => (['id', 'createdAt', 'expiresAt'].includes(key) ? undefined : value)).replaceAll(email, '<address>')

beforeAll(async () => {
  vi.stubEnv('NEXTAUTH_URL', 'http://localhost:3000')
  vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
    dispatch(url.replace('http://localhost', ''), { method: init.method, body: init.body as string }))
  prisma = await connectAppPrisma()
  const { inviteRateLimiter } = await import('@/lib/rate-limiter')
  vi.spyOn(inviteRateLimiter, 'checkRateLimitByKeyAsync').mockResolvedValue({ allowed: true, remaining: 1, resetTime: 0 } as never)
  people = await createPeople(prisma, prefix)
}, 60_000)

beforeEach(async () => {
  world = await createProject(prisma, people, `${prefix} Launch`)
  mails.length = 0
})

afterAll(async () => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  if (!prisma) return
  await prisma.user.deleteMany({ where: { id: people?.AG?.id ?? '' } })
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe.each(VIA)('ADEV-1626: adding an address to a project, through %s', via => {
  const add = (email: string) => {
    as('PO')
    return TRANSPORTS[via].add(world.projectId, { email })
  }

  it('gives an unproven account nothing until the emailed link is used', async () => {
    const squatter = await squat(newAddress())
    const answer = await add(squatter.email)
    expect(answer.ok).toBe(true)
    expect(await prisma.projectMember.count({ where: { userId: squatter.id } })).toBe(0)
    expect(await opens(squatter, world.L1)).toBe(false)

    expect((await accept(tokenSentTo(squatter.email))).ok).toBe(true)
    expect(await opens(squatter, world.L1)).toBe(true)
  })

  it('answers as it does for an address with no account', async () => {
    const squatter = await squat(newAddress())
    const nobody = newAddress()
    expect(comparable((await add(squatter.email)).body, squatter.email)).toBe(comparable((await add(nobody)).body, nobody))
  })

  it('still adds an account whose address is proven, by email or by a sign-in provider', async () => {
    const verified = await squat(newAddress(), { emailVerified: new Date() })
    const google = await squat(newAddress(), {
      accounts: { create: { type: 'oauth', provider: 'google', providerAccountId: `${prefix}-${sequence}` } },
    })
    const placeholder = await squat(newAddress(), { isPlaceholder: true })
    for (const person of [verified, google, placeholder]) {
      expect((await add(person.email)).body.member).toMatchObject({ user: { id: person.id } })
    }
    expect(mails).toEqual([])
  })

  it('leaves somebody unproven who is already in as they are', async () => {
    const member = await squat(newAddress())
    await prisma.projectMember.create({ data: { projectId: world.projectId, userId: member.id, role: 'admin' } })
    expect((await add(member.email)).body.member).toMatchObject({ user: { id: member.id }, role: 'admin' })
    expect(mails).toEqual([])
  })

  it('still adds an unproven account by id', async () => {
    const guest = await squat(newAddress())
    await prisma.listMember.create({ data: { listId: world.L2, userId: guest.id, role: 'member' } })
    as('PO')
    expect((await TRANSPORTS[via].add(world.projectId, { userId: guest.id })).body.member).toMatchObject({ user: { id: guest.id } })
  })
})

describe.each(['v1', 'MCP', 'legacy'] as const)('ADEV-1626: adding an address to a list, through %s', via => {
  const add = (email: string) => {
    as('LO')
    return ADD_TO_LIST[via](world.L9, email)
  }

  it('gives an unproven account nothing until the emailed link is used', async () => {
    const squatter = await squat(newAddress())
    await add(squatter.email)
    expect(await prisma.listMember.count({ where: { userId: squatter.id } })).toBe(0)
    expect(await opens(squatter, world.L9)).toBe(false)

    expect((await accept(tokenSentTo(squatter.email))).ok).toBe(true)
    expect(await opens(squatter, world.L9)).toBe(true)
  })

  it('answers as it does for an address with no account', async () => {
    const squatter = await squat(newAddress())
    const nobody = newAddress()
    expect(comparable((await add(squatter.email)).body, squatter.email)).toBe(comparable((await add(nobody)).body, nobody))
  })

  it('still adds a proven account and an agent at once', async () => {
    const verified = await squat(newAddress(), { emailVerified: new Date() })
    const agent = await squat(newAddress(), { isAIAgent: true })
    await add(verified.email)
    await add(agent.email)
    const seats = await prisma.listMember.findMany({ where: { listId: world.L9 }, select: { userId: true } })
    expect(seats.map(seat => seat.userId).sort()).toEqual([verified.id, agent.id].sort())
  })
})

describe('ADEV-1626: MCP list invitations', () => {
  it('asking again changes the role of the one invitation, and cancelling it ends the link', async () => {
    const email = newAddress()
    as('LO')
    await mcpAdd(world.L9, email)
    await mcpAdd(world.L9, email.toUpperCase(), 'admin')
    expect(await prisma.invitation.findMany({ where: { email }, select: { role: true, status: true } }))
      .toEqual([{ role: 'admin', status: 'PENDING' }])
    expect(mails).toHaveLength(1)

    const { removeListMember } = await import('@/app/api/mcp/operations/handlers/member-operations')
    await removeListMember('', world.L9, undefined, email, true, people.LO.id)
    as(await squat(email))
    expect((await accept(tokenSentTo(email))).ok).toBe(false)
  })
})

describe('ADEV-1626: the other ways an address becomes access', () => {
  it('a new list invites an unproven address instead of adding it', async () => {
    const squatter = await squat(newAddress())
    as('LO')
    const { body } = await request('POST', '/api/v1/lists', { name: `${prefix} new`, privacy: 'PRIVATE', memberEmails: [squatter.email] })
    expect(await prisma.listMember.count({ where: { listId: body.list.id, userId: squatter.id } })).toBe(0)
    expect(mails.map(mail => mail.to)).toEqual([squatter.email])
  })

  it('assigning a task by address invites, and does not say the account exists', async () => {
    const squatter = await squat(newAddress())
    const task = await prisma.task.create({
      data: { title: `${prefix} task`, creator: { connect: { id: people.LO.id } }, lists: { connect: { id: world.L9 } } },
    })
    as('LO')
    const { POST } = await import('@/app/api/invitations/route')
    const answer = await POST(new NextRequest('http://localhost/api/invitations', {
      method: 'POST', body: JSON.stringify({ email: squatter.email, type: 'TASK_ASSIGNMENT', taskId: task.id }),
    }))
    expect(await answer.json()).toMatchObject({ success: true, userExists: false })
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).assigneeId).toBeNull()
  })

  it('an invited account cannot read the link, or the invitation, without the mailbox', async () => {
    const squatter = await squat(newAddress())
    const { inviteToList } = await import('@/lib/list-invite')
    const invited = await inviteToList({
      listId: world.L9, inviter: { ...people.LO, name: null }, email: squatter.email, role: 'member',
    })
    expect(invited.ok).toBe(true)
    const { GET } = await import('@/app/api/invitations/route')
    const read = async () => (await GET(new NextRequest('http://localhost/api/invitations'))).json()
    as(squatter)
    expect((await read()).invitations).toEqual([])
    as('LO')
    const sent = (await read()).invitations.filter((invitation: { email: string }) => invitation.email === squatter.email)
    expect(sent).toHaveLength(1)
    expect(sent[0]).not.toHaveProperty('token')
  })
})
