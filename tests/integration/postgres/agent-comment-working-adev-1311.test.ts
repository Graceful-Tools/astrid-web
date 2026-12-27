import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1311: an agent on someone's own computer claims and renews a task over
 * the claim routes. While a person's comment waits for it, the people on the
 * task are sent the typing events the apps already draw.
 */
const broadcastToUsers = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/sse-utils', async () => ({
  ...(await vi.importActual<typeof import('@/lib/sse-utils')>('@/lib/sse-utils')),
  broadcastToUsers,
}))
const enqueueJob = vi.hoisted(() => vi.fn(async () => 'queued'))
vi.mock('@/lib/jobs/queue', () => ({ enqueueJob }))
const authenticateAPI = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-auth-middleware', async () => ({
  ...(await vi.importActual<typeof import('@/lib/api-auth-middleware')>('@/lib/api-auth-middleware')),
  authenticateAPI,
  requireScopes: vi.fn(),
}))

let prisma: PrismaClient
let agentId: string
const prefix = runPrefix('commentworking')

beforeAll(async () => {
  prisma = await connectAppPrisma()
  const { agentEmail } = await import('@/lib/brand/agent-emails')
  agentId = (await prisma.user.upsert({
    where: { email: agentEmail('claude') },
    update: { isAIAgent: true, isActive: true, name: 'Claude Agent' },
    create: { email: agentEmail('claude'), name: 'Claude Agent', isAIAgent: true },
  })).id
})

beforeEach(() => broadcastToUsers.mockClear())

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

let boards = 0
async function board(listId?: string) {
  const key = `${prefix}-${(boards += 1)}`
  const owner = await prisma.user.create({ data: buildUserCreate({ email: `${key}-owner@example.test` }) })
  const member = await prisma.user.create({ data: buildUserCreate({ email: `${key}-member@example.test` }) })
  const list = await prisma.taskList.create({ data: buildListCreate(owner.id, listId ? { id: listId } : {}) })
  await prisma.listMember.create({ data: { listId: list.id, userId: member.id, role: 'member' } })
  const task = await prisma.task.create({
    data: buildTaskCreate(owner.id, list.id, {
      title: key, statusRole: 'ready', assignee: { connect: { id: agentId } }, assigneeIds: [agentId],
    }),
  })
  const user = { id: owner.id, email: owner.email, name: owner.name, isAIAgent: false }
  const agent = await prisma.user.findUniqueOrThrow({ where: { id: agentId } })
  authenticateAPI.mockResolvedValue({
    userId: owner.id, source: 'oauth', scopes: ['tasks:write'], isAIAgent: false, user, agentUser: agent,
  })
  return { owner, member, list, task, to: [owner.id, member.id].sort() }
}

async function post(route: 'claim' | 'claim-fixall', taskId: string, body: Record<string, unknown>) {
  const { POST } = route === 'claim'
    ? await import('@/app/api/v1/tasks/[id]/claim/route')
    : await import('@/app/api/v1/tasks/[id]/claim-fixall/route')
  const response = await POST(
    new NextRequest(`http://localhost/api/v1/tasks/${taskId}/${route}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: taskId }) },
  )
  return { status: response.status, body: await response.json() }
}
const claim = (taskId: string, action: string) =>
  post('claim', taskId, { action, ...(action === 'claim' ? { device: 'my-mac' } : {}) })

const write = (taskId: string, authorId: string | null, content: string) =>
  prisma.comment.create({ data: { taskId, authorId, content } })

const typing = () =>
  (broadcastToUsers.mock.calls as unknown as Array<[string[], { type: string; data: Record<string, unknown> }]>)
    .filter(([, event]) => event.type.startsWith('agent_typing'))
    .map(([to, event]) => ({ to: [...to].sort(), type: event.type, data: event.data }))

const started = (to: string[], taskId: string) =>
  ({ to, type: 'agent_typing_start', data: { agentId, agentName: 'Claude', taskId } })
const stopped = (to: string[], taskId: string) => ({ to, type: 'agent_typing_stop', data: { agentId, taskId } })

describe('an agent on a computer works on a comment (ADEV-1311)', () => {
  it('starts on the claim, again on each renewal, and stops at the answer', async () => {
    const { owner, task, to } = await board()
    await write(task.id, owner.id, 'Can you check the totals?')

    // The pickup comment the claim writes is the agent's, and is not an answer.
    const claimed = await claim(task.id, 'claim')
    expect(claimed.body).toMatchObject({ outcome: 'claimed', renewSeconds: 20 })
    expect((await claim(task.id, 'heartbeat')).body).toMatchObject({ outcome: 'renewed', renewSeconds: 20 })
    expect(typing()).toEqual([started(to, task.id), started(to, task.id)])

    broadcastToUsers.mockClear()
    const { postCommentAs } = await import('@/services/post-comment-as')
    await postCommentAs({ taskId: task.id, authorId: agentId, content: 'They add up.' })
    expect(typing()).toEqual([stopped(to, task.id)])

    broadcastToUsers.mockClear()
    const quiet = await claim(task.id, 'heartbeat')
    expect(quiet.body.outcome).toBe('renewed')
    expect(quiet.body).not.toHaveProperty('renewSeconds')
    expect(typing()).toEqual([])

    // A follow-up is a new question.
    await write(task.id, owner.id, 'And last month?')
    expect((await claim(task.id, 'heartbeat')).body.renewSeconds).toBe(20)
    expect(typing()).toEqual([started(to, task.id)])
  })

  it('stops when the agent lets go', async () => {
    const { owner, task, to } = await board()
    await write(task.id, owner.id, 'Please look')
    await claim(task.id, 'claim')
    broadcastToUsers.mockClear()
    expect((await claim(task.id, 'release')).body.outcome).toBe('released')
    expect(typing()).toEqual([stopped(to, task.id)])
  })

  it('stops when a person takes the task out of Doing', async () => {
    const { owner, task, to } = await board()
    await write(task.id, owner.id, 'Please look')
    await claim(task.id, 'claim')
    broadcastToUsers.mockClear()

    const existingTask = await prisma.task.findUniqueOrThrow({ where: { id: task.id } })
    const { broadcastTaskUpdated } = await import('@/services/task-update-broadcast')
    const update = (after: Record<string, unknown>) => broadcastTaskUpdated({
      task: { ...existingTask, lists: [], ...after }, existingTask, assigneeWritten: false, justCompleted: false,
      audience: new Set(), viewers: new Set(), actorId: owner.id, legacySsePayload: false,
    })
    await update({ title: 'Renamed' })
    expect(typing()).toEqual([])
    await update({ statusRole: 'ready' })
    expect(typing()).toEqual([stopped(to, task.id)])
  })

  it('says nothing when no person is waiting', async () => {
    const { member, task } = await board()
    await write(task.id, null, 'Someone created this task')
    expect((await claim(task.id, 'claim')).body).not.toHaveProperty('renewSeconds')
    // Written to someone else on the task.
    await write(task.id, member.id, `@[Someone](${member.id}) what do you think?`)
    expect((await claim(task.id, 'heartbeat')).body).not.toHaveProperty('renewSeconds')
    expect(typing()).toEqual([])
  })

  it('starts for a loop that claims through claim-fixall too', async () => {
    // That route takes only Astrid's own boards.
    const { FIXALL_CLAIM_BOARD_IDS } = await import('@/lib/fixall-claim')
    const { owner, task, to } = await board(FIXALL_CLAIM_BOARD_IDS[0])
    await write(task.id, owner.id, 'Please look')
    const claimed = await post('claim-fixall', task.id, {
      action: 'ready', agent: 'claude', lease: true, device: 'my-mac', commentWatermark: null,
    })
    expect(claimed.body).toMatchObject({ claimed: true })
    expect(typing()).toEqual([started(to, task.id)])
  })
})
