import { NextRequest } from 'next/server'
import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { installTestListPermissionsCore } from '@/tests/helpers/list-permissions-core'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1503: a project member with no seat on the project's list could read its tasks and pass the
 * write check, but the app names a task's lists in every change, and the check on those lists did not
 * load the project. So every move and every new task was refused. Run through the routes, on real rows;
 * only authentication is replaced.
 */
let currentUserId = ''
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: currentUserId, source: 'oauth', scopes: ['*'], isAIAgent: false,
    user: { id: currentUserId, email: 'caller@example.test', name: 'Caller', isAIAgent: false },
  })),
}))

installTestListPermissionsCore()

const prefix = runPrefix('projectwrites')
let prisma: PrismaClient
let people: Record<'owner' | 'projectMember' | 'viewer' | 'siblingMember' | 'stranger', { id: string }>
let listId: string
let taskId: string

beforeAll(async () => {
  prisma = await connectAppPrisma()
  const make = (name: string) => prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test` }) })
  people = { owner: await make('owner'), projectMember: await make('pm'), viewer: await make('viewer'), siblingMember: await make('sibling'), stranger: await make('stranger') }
  const project = await prisma.project.create({
    data: {
      name: `${prefix}-project`, color: '#3b82f6', ownerId: people.owner.id,
      members: { create: { userId: people.projectMember.id, role: 'member' } },
    },
  })
  const list = await prisma.taskList.create({
    data: {
      ...buildListCreate(people.owner.id, { project: { connect: { id: project.id } } }),
      listMembers: { create: [{ userId: people.viewer.id, role: 'viewer' }] },
    },
  })
  // A seat on one list of a project is not a seat on the project's other lists.
  await prisma.taskList.create({
    data: {
      ...buildListCreate(people.owner.id, { project: { connect: { id: project.id } } }),
      listMembers: { create: [{ userId: people.siblingMember.id, role: 'member' }] },
    },
  })
  listId = list.id
  taskId = (await prisma.task.create({ data: { title: `${prefix} task`, creatorId: people.owner.id, lists: { connect: { id: listId } } } })).id
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

const request = (method: string, body: object) =>
  new NextRequest('http://localhost/api/v1/tasks', { method, body: JSON.stringify(body) })

/** What the app sends for a card dropped on a column: the new status, and the lists the task is in. */
async function move(person: keyof typeof people, statusRole: string) {
  currentUserId = people[person].id
  const { PUT } = await import('@/app/api/v1/tasks/[id]/route')
  const response = await (PUT as (req: NextRequest, ctx: { params: Promise<{ id: string }> }) => Promise<Response>)(
    request('PUT', { statusRole, completed: false, listIds: [listId] }), { params: Promise.resolve({ id: taskId }) },
  )
  return response.status
}

async function create(person: keyof typeof people) {
  currentUserId = people[person].id
  const { POST } = await import('@/app/api/v1/tasks/route')
  return (await (POST as unknown as (req: NextRequest) => Promise<Response>)(request('POST', { title: `${prefix} new`, listIds: [listId] }))).status
}

describe("changing a project's tasks without a seat on the list (ADEV-1503)", () => {
  it('lets a project member move a card, and saves it', async () => {
    expect(await move('projectMember', 'doing')).toBe(200)
    const saved = await prisma.task.findUniqueOrThrow({ where: { id: taskId }, include: { lists: true } })
    expect(saved.statusRole).toBe('doing')
    expect(saved.lists.map(list => list.id)).toEqual([listId])
  })

  it('lets a project member add a task', async () => {
    expect(await create('projectMember')).toBe(201)
  })

  it.each(['viewer', 'siblingMember', 'stranger'] as const)('still refuses a %s both', async person => {
    expect(await move(person, 'ready')).toBe(403)
    expect(await create(person)).toBe(403)
  })
})
