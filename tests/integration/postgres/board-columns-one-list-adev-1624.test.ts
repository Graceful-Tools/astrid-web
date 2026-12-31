import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1624, row A11 and rule R9 of docs/specs/PROJECT_MEMBERSHIP.md: everybody on one private list
 * of a project sees the board's columns, and nothing else about the project. A stranger sees nothing.
 */
const caller = vi.hoisted(() => ({ id: '' }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.id, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: caller.id, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))

const ON_THE_LIST = ['listOwner', 'listAdmin', 'guest', 'viewer'] as const
const IN_THE_PROJECT = ['projectOwner', 'projectMember'] as const
type Person = (typeof ON_THE_LIST)[number] | (typeof IN_THE_PROJECT)[number] | 'stranger'

const prefix = runPrefix('board-columns').toLowerCase()
const id = {} as Record<Person, string>
let prisma: PrismaClient
let L1 = ''

const COLUMNS = [
  { role: 'doing', name: 'In progress', order: 0 },
  { role: 'custom-review', name: 'Review', order: 1 },
]

async function readL1(person: Person): Promise<{ status: number; text: string }> {
  caller.id = id[person]
  const { GET } = await import('@/app/api/v1/lists/[id]/route')
  const response = await GET(new NextRequest(`http://localhost/api/v1/lists/${L1}`), { params: Promise.resolve({ id: L1 }) })
  return { status: response.status, text: await response.text() }
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  for (const person of [...ON_THE_LIST, ...IN_THE_PROJECT, 'stranger'] as const) {
    id[person] = (await prisma.user.create({
      data: buildUserCreate({ email: `${prefix}-${person.toLowerCase()}@example.test`, name: person }),
    })).id
  }
  const project = await prisma.project.create({
    data: {
      name: `${prefix}-project`, color: '#3b82f6', ownerId: id.projectOwner,
      members: { create: [{ userId: id.projectMember, role: 'member' }] },
      customStates: [
        { role: 'doing', name: 'In progress', order: 0 },
        { role: 'custom-review', name: 'Review', description: 'Ask Sam first', order: 1 },
      ],
    },
  })
  L1 = (await prisma.taskList.create({
    data: buildListCreate(id.listOwner, {
      name: `${prefix} L1`,
      privacy: 'PRIVATE',
      project: { connect: { id: project.id } },
      listMembers: {
        create: [
          { userId: id.listAdmin, role: 'admin' },
          { userId: id.guest, role: 'member' },
          { userId: id.viewer, role: 'viewer' },
        ],
      },
    }),
  })).id
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe("ADEV-1624: a private list brings its board's columns", () => {
  it.each([...ON_THE_LIST, ...IN_THE_PROJECT])('to %s', async person => {
    const { status, text } = await readL1(person)
    expect(status, text).toBe(200)
    expect(JSON.parse(text).list.boardStates).toEqual(COLUMNS)
    for (const secret of [`${prefix}-project`, 'Ask Sam first']) expect(text).not.toContain(secret)
  })

  it('and to a stranger, nothing', async () => {
    const { status, text } = await readL1('stranger')
    expect(status).toBe(404)
    expect(text).not.toContain('Review')
  })

  it('and on the live event, to whoever it sends the list to', async () => {
    const { loadV1ListsForViewers } = await import('@/lib/lists/v1-list-shape')
    const lists = await loadV1ListsForViewers(L1, Object.values(id))
    // A read-only seat hears the event without the list, as before, and reads the list again.
    for (const person of ['stranger', 'viewer'] as const) expect(lists.has(id[person]), person).toBe(false)
    for (const person of ['listOwner', 'listAdmin', 'guest'] as const) {
      expect(lists.get(id[person])?.boardStates, person).toEqual(COLUMNS)
    }
  })
})
