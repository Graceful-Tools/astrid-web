/**
 * Regression for ADEV-1597: list and task answers carried other people's whole `User` rows,
 * the email-change token and the AI-credential blob included. Real rows, because the bug is in
 * what the queries select: a mocked client returns whatever the test hands it.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { copyListWithTasks } from '@/lib/copy-utils'
import { setListFavorite } from '@/lib/list-favorite'
import { copyTaskForUser } from '@/lib/task-copy-flow'
import { createTaskWithSideEffects, getTaskForUser, updateTaskWithSideEffects } from '@/services/task.service'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

const caller = vi.hoisted(() => ({ id: '', email: '', name: null as string | null }))
vi.mock('@/lib/session-utils', () => ({
  getUnifiedSession: vi.fn(async () => ({ user: { ...caller } })),
}))
// Its webhook would leave the process; the answer is what is under test.
vi.mock('@/lib/ai-agent-webhook-service', () => ({
  aiAgentWebhookService: {
    sendToUserWebhook: vi.fn(async () => ({ sent: false })),
    notifyTaskAssignment: vi.fn(async () => undefined),
  },
}))

const SECRET = 'PRIVATE-COLUMN'
const prefix = runPrefix('user-columns')

let prisma: PrismaClient
interface Person { id: string; email: string; name: string | null }
let owner: Person
let member: Person
let agent: Person
let invitee: Person
let listId: string
let taskId: string

/** A user with something in every column that must stay on the server. */
const newUser = (tag: string, extra: Parameters<typeof buildUserCreate>[0] = {}): Promise<Person> =>
  prisma.user.create({
    data: buildUserCreate({
      email: `${prefix}-${tag}@example.test`,
      emailVerificationToken: `${SECRET}-${prefix}-${tag}`,
      pendingEmail: `${SECRET}@example.test`,
      mcpSettings: JSON.stringify({ note: SECRET }),
      aiAssistantSettings: JSON.stringify({ note: SECRET }),
      webhookUrl: `https://${SECRET}.example.test`,
      ...extra,
    }),
    select: { id: true, email: true, name: true },
  })

const as = (person: Person) => Object.assign(caller, person)

/** What the caller would receive, checked for the planted values. */
function expectNoPrivateColumns(answer: unknown) {
  const text = JSON.stringify(answer)
  expect(text).not.toContain(SECRET)
  expect(text).not.toContain('emailVerificationToken')
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  owner = await newUser('owner')
  member = await newUser('member')
  invitee = await newUser('invitee')
  agent = await newUser('agent', { isAIAgent: true, aiAgentType: 'claude_agent' })
  const list = await prisma.taskList.create({
    data: buildListCreate(owner.id, {
      defaultAssigneeId: owner.id,
      githubRepositoryId: 'example/repo',
      listMembers: { create: [{ userId: member.id, role: 'member' }, { userId: agent.id, role: 'member' }] },
    }),
  })
  listId = list.id
  const task = await prisma.task.create({
    data: buildTaskCreate(owner.id, listId, {
      title: `${prefix}-task`,
      isPrivate: false,
      assignee: { connect: { id: owner.id } },
    }),
  })
  taskId = task.id
  await prisma.comment.create({ data: { taskId, authorId: owner.id, content: 'Hello' } })
})

afterAll(async () => {
  if (prisma) {
    await cleanupPrefix(prisma, prefix)
    await prisma.$disconnect()
  }
})

describe('ADEV-1597: no answer carries private User columns', () => {
  it('GET /api/lists/:id/tasks', async () => {
    as(member)
    const { GET } = await import('@/app/api/lists/[id]/tasks/route')
    const response = await GET(new NextRequest(`http://localhost/api/lists/${listId}/tasks`), {
      params: Promise.resolve({ id: listId }),
    })
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.tasks.find((task: { id: string }) => task.id === taskId).creator).toMatchObject({ id: owner.id, email: owner.email })
    expectNoPrivateColumns(body)
  })

  it.each(['LIST_SHARING', 'TASK_ASSIGNMENT'] as const)('accepting a %s invitation', async type => {
    const token = `${prefix}-${type}`
    await prisma.invitation.create({
      data: {
        token, type, email: invitee.email, senderId: owner.id, role: 'member',
        ...(type === 'LIST_SHARING' ? { listId } : { taskId }),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    })
    as(invitee)
    const { POST } = await import('@/app/api/invitations/[token]/route')
    const response = await POST(new NextRequest(`http://localhost/api/invitations/${token}`, { method: 'POST' }), {
      params: Promise.resolve({ token }),
    })
    const body = await response.json()
    expect(response.status, JSON.stringify(body)).toBe(200)
    expect(body.success).toBe(true)
    expectNoPrivateColumns(body)
  })

  it('POST /api/coding-workflow/create', async () => {
    as(member)
    const { POST } = await import('@/app/api/coding-workflow/create/route')
    const response = await POST(new NextRequest('http://localhost/api/coding-workflow/create', {
      method: 'POST',
      body: JSON.stringify({ taskId, assigneeId: agent.id }),
    }))
    const body = await response.json()
    expect(response.status, JSON.stringify(body)).toBe(200)
    expect(body.workflow.taskId).toBe(taskId)
    expectNoPrivateColumns(body)
  })

  it('copying a task with its comments', async () => {
    const result = await copyTaskForUser({ taskId, userId: member.id, includeComments: true })
    if (!result.ok) throw new Error(result.error)
    expect((result.task.comments as Array<{ author: { id: string } | null }>).some(c => c.author?.id === owner.id)).toBe(true)
    expectNoPrivateColumns(result)
  })

  it('copying a list', async () => {
    const result = await copyListWithTasks(listId, { newOwnerId: member.id, includeTasks: true })
    expect(result).toMatchObject({ success: true })
    expectNoPrivateColumns(result)
  })

  it('favoriting a list', async () => {
    const result = await setListFavorite({ userId: member.id, listId, isFavorite: true })
    expect(result).toMatchObject({ ok: true, list: { defaultAssignee: { id: owner.id } } })
    expectNoPrivateColumns(result)
  })

  it('the task the services hand every surface', async () => {
    const created = await createTaskWithSideEffects({
      input: { title: `${prefix}-created`, listIds: [listId] }, actorId: owner.id,
    })
    expect(created).toMatchObject({ ok: true })
    expectNoPrivateColumns(created)

    const updated = await updateTaskWithSideEffects({ taskId, actorId: owner.id, intent: { priority: 2 } })
    expect(updated).toMatchObject({ ok: true })
    expectNoPrivateColumns(updated)

    const read = await getTaskForUser(taskId, member.id)
    expect(read).toMatchObject({ ok: true })
    expectNoPrivateColumns(read)
  })
})
