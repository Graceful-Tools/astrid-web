/**
 * ADEV-1459: "Add member" with an email that has no account, through to membership.
 *
 * The mocked tests each own half of this: one checks the invitation write, one checks
 * accepting a hand-made row. Both passed while Add Member wrote a table the emailed link
 * never read (task 706230e3). Here the token comes from the emailed link and both halves
 * share one real Postgres. Only the signed-in identity and the mail transport are replaced.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ListInvitationData } from '@/lib/email'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

const caller = vi.hoisted(() => ({ userId: '', email: '' }))
const sendListInvitationEmail = vi.hoisted(() => vi.fn<(data: ListInvitationData) => Promise<void>>())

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
vi.mock('@/lib/email', () => ({ sendListInvitationEmail }))

interface Person { id: string; email: string }

let prisma: PrismaClient
const prefix = runPrefix('invite1459')
let addMember: typeof import('@/app/api/v1/lists/[id]/members/route').POST
let readList: typeof import('@/app/api/v1/lists/[id]/route').GET
let viewInvitation: typeof import('@/app/api/invitations/[token]/route').GET
let acceptInvitation: typeof import('@/app/api/invitations/[token]/route').POST

beforeAll(async () => {
  vi.stubEnv('NEXTAUTH_URL', 'http://localhost:3000')
  prisma = await connectAppPrisma()
  ;({ POST: addMember } = await import('@/app/api/v1/lists/[id]/members/route'))
  ;({ GET: readList } = await import('@/app/api/v1/lists/[id]/route'))
  ;({ GET: viewInvitation, POST: acceptInvitation } = await import('@/app/api/invitations/[token]/route'))
})

afterAll(async () => {
  vi.unstubAllEnvs()
  if (prisma) {
    // Invitations have no foreign key to the list; they go with their sender (onDelete: Cascade).
    await cleanupPrefix(prisma, prefix)
    const leftOver = await prisma.invitation.count({ where: { email: { startsWith: prefix } } })
    await prisma.$disconnect()
    expect(leftOver).toBe(0)
  }
})

beforeEach(() => {
  sendListInvitationEmail.mockReset()
  sendListInvitationEmail.mockResolvedValue(undefined)
})

const as = (person: Person) => { caller.userId = person.id; caller.email = person.email }

const newUser = (email: string): Promise<Person> =>
  prisma.user.create({ data: buildUserCreate({ email }), select: { id: true, email: true } })

const request = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/x', {
    method,
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })

const readListAs = (person: Person, listId: string) => {
  as(person)
  return readList(request('GET'), { params: Promise.resolve({ id: listId }) })
}

const viewAs = (person: Person, token: string) => {
  as(person)
  return viewInvitation(request('GET'), { params: Promise.resolve({ token }) })
}

const acceptAs = (person: Person, token: string) => {
  as(person)
  return acceptInvitation(request('POST'), { params: Promise.resolve({ token }) })
}

const membership = (listId: string, userId: string) =>
  prisma.listMember.findUnique({ where: { listId_userId: { listId, userId } }, select: { role: true } })

/** The owner invites an address nobody has an account for; returns the token in the emailed link. */
async function inviteByEmail(tag: string, role: 'member' | 'admin') {
  const owner = await newUser(`${prefix}-${tag}-owner@example.test`)
  const list = await prisma.taskList.create({ data: buildListCreate(owner.id) })
  const email = `${prefix}-${tag}-invitee@example.test`

  as(owner)
  const response = await addMember(request('POST', { email, role }), {
    params: Promise.resolve({ id: list.id }),
  })
  expect(response.status).toBe(200)

  expect(sendListInvitationEmail).toHaveBeenCalledTimes(1)
  const mail = sendListInvitationEmail.mock.calls[0][0]
  expect(mail.to).toBe(email)
  const [, invitePath, token] = new URL(mail.invitationUrl).pathname.split('/')
  expect(invitePath).toBe('invite')

  return { listId: list.id, email, token }
}

describe('accepting an emailed list invitation (ADEV-1459)', () => {
  it.each(['member', 'admin'] as const)('makes the invited person a list %s', async role => {
    const { listId, email, token } = await inviteByEmail(role, role)
    const invitee = await newUser(email)
    expect((await readListAs(invitee, listId)).status).toBe(404)

    const viewed = await viewAs(invitee, token)
    expect(viewed.status).toBe(200)
    expect((await viewed.json()).invitation).toMatchObject({ email, type: 'LIST_SHARING' })

    expect((await acceptAs(invitee, token)).status).toBe(200)

    expect(await membership(listId, invitee.id)).toEqual({ role })
    const invitations = await prisma.invitation.findMany({
      where: { email },
      select: { status: true, receiverId: true, listId: true },
    })
    expect(invitations).toEqual([{ status: 'ACCEPTED', receiverId: invitee.id, listId }])

    const read = await readListAs(invitee, listId)
    expect(read.status).toBe(200)
    expect((await read.json()).list.id).toBe(listId)
  })

  it('refuses another account and leaves the invitation usable', async () => {
    const { listId, email, token } = await inviteByEmail('stranger', 'member')
    const stranger = await newUser(`${prefix}-stranger-other@example.test`)

    expect((await acceptAs(stranger, token)).status).toBe(403)
    expect(await membership(listId, stranger.id)).toBeNull()

    const invitee = await newUser(email)
    expect((await acceptAs(invitee, token)).status).toBe(200)
  })

  it('answers 410 to a second accept and keeps the membership', async () => {
    const { listId, email, token } = await inviteByEmail('twice', 'member')
    const invitee = await newUser(email)

    expect((await acceptAs(invitee, token)).status).toBe(200)
    expect((await acceptAs(invitee, token)).status).toBe(410)
    expect(await membership(listId, invitee.id)).toEqual({ role: 'member' })
  })
})
