import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1596: `excludeListId` leaves a list's people out of the contact results. A contact that goes
 * missing tells the caller who is on that list, so it may only say what the caller can already see.
 * Real rows and the real routes; only signing in is replaced.
 */
const caller = vi.hoisted(() => ({ id: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.id, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: caller.id, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))

/** `seated` is in the project and has a seat of their own too; `invited` has a pending invitation. */
const PEOPLE = ['projectOwner', 'projectMember', 'seated', 'listOwner', 'listAdmin', 'guest', 'invited', 'stranger'] as const
type Person = (typeof PEOPLE)[number]

const prefix = runPrefix('contacts').toLowerCase()
const addressOf = (person: Person) => `${prefix}-${person.toLowerCase()}@example.test`
const id = {} as Record<Person, string>
let prisma: PrismaClient
let listId = ''

const routes = {
  search: async () => (await import('@/app/api/v1/contacts/search/route')).GET,
  recommended: async () => (await import('@/app/api/v1/contacts/recommended/route')).GET,
}

/** Whom the route offers. Everybody has everybody in their contacts, themselves included. */
async function offered(route: keyof typeof routes, person: Person, excludeListId?: string): Promise<Person[]> {
  caller.id = id[person]
  const query = new URLSearchParams({ q: prefix, limit: '50', ...(excludeListId ? { excludeListId } : {}) })
  const handler = (await routes[route]()) as unknown as (req: NextRequest, ctx: { params: Promise<object> }) => Promise<Response>
  const response = await handler(new NextRequest(`http://localhost/api/v1/contacts/${route}?${query}`), { params: Promise.resolve({}) })
  const body = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(200)
  const emails = (body.results ?? body.recommended).map((contact: { email: string }) => contact.email)
  return PEOPLE.filter(other => emails.includes(addressOf(other)))
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  for (const person of PEOPLE) {
    id[person] = (await prisma.user.create({ data: buildUserCreate({ email: addressOf(person), name: person }) })).id
  }
  await prisma.addressBookContact.createMany({
    data: PEOPLE.flatMap(person => PEOPLE.map(other => ({ userId: id[person], email: addressOf(other) }))),
  })
  const project = await prisma.project.create({
    data: {
      name: `${prefix}-project`, color: '#3b82f6', ownerId: id.projectOwner,
      members: { create: (['projectMember', 'seated'] as const).map(person => ({ userId: id[person], role: 'member' })) },
    },
  })
  listId = (await prisma.taskList.create({
    data: {
      ...buildListCreate(id.listOwner, { project: { connect: { id: project.id } } }),
      listMembers: { create: [
        { userId: id.listAdmin, role: 'admin' },
        { userId: id.guest, role: 'member' },
        { userId: id.seated, role: 'member' },
      ] },
      listInvites: { create: [{ email: addressOf('invited'), token: `${prefix}-token`, createdBy: id.listOwner }] },
    },
  })).id
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe.each(['search', 'recommended'] as const)('GET /api/v1/contacts/%s?excludeListId (ADEV-1596)', route => {
  it('gives a stranger the same people as without the list', async () => {
    const all = await offered(route, 'stranger')
    expect(all).toEqual(expect.arrayContaining(['projectOwner', 'projectMember', 'listOwner', 'guest', 'invited']))
    expect(await offered(route, 'stranger', listId)).toEqual(all)
  })

  it('gives somebody who is only invited the same people too', async () => {
    expect(await offered(route, 'invited', listId)).toEqual(await offered(route, 'invited'))
  })

  it('leaves out everyone on the list for a project member', async () => {
    expect(await offered(route, 'projectMember', listId)).toEqual(['invited', 'stranger'])
  })

  it("leaves out the list's own people for a guest, and does not confirm a project person's address", async () => {
    expect(await offered(route, 'guest', listId)).toEqual(['projectOwner', 'projectMember', 'invited', 'stranger'])
  })

  it('leaves out pending invitations for whoever manages the members', async () => {
    expect(await offered(route, 'projectOwner', listId)).toEqual(['stranger'])
    for (const manager of ['listOwner', 'listAdmin'] as const) {
      expect(await offered(route, manager, listId)).toEqual(['projectOwner', 'projectMember', 'stranger'])
    }
  })

  it('ignores a list that does not exist', async () => {
    expect(await offered(route, 'guest', 'no-such-list')).toEqual(await offered(route, 'guest'))
  })
})
