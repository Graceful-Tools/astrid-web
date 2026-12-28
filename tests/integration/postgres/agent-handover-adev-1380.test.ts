/**
 * ADEV-1380: the agent holding a task hands it to another agent on the same list, through the real
 * route on a real Postgres, so consent, list roles and the claim columns are the real ones.
 *
 * Jon owns the list, Cathy is a member, and each has agents of their own on it. The agents call with
 * their own keys unless a test says otherwise.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { customAgentEmail } from '@/lib/brand/agent-emails'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/** Who the routes think is calling. Authentication is not what this file is about. */
const caller = vi.hoisted(() => ({ id: '', email: '', isAIAgent: false }))
vi.mock('@/lib/api-auth-middleware', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api-auth-middleware')>()),
  authenticateAPI: vi.fn(async () => ({
    userId: caller.id, source: 'oauth', scopes: ['*'], isAIAgent: caller.isAIAgent,
    user: { id: caller.id, email: caller.email, name: null, isAIAgent: caller.isAIAgent },
  })),
}))

interface Account { id: string; email: string; isAIAgent?: boolean }

let prisma: PrismaClient
const prefix = runPrefix('agent-handover')
const agentIds: string[] = []
let jon: Account
let cathy: Account
let jonsClaude: Account
let jonsCodex: Account
let cathysCopilot: Account
let listId = ''

const person = (name: string): Promise<Account> =>
  prisma.user.create({ data: { email: `${prefix}-${name.toLowerCase()}@example.test`, name }, select: { id: true, email: true } })

async function agentOf(owner: Account, kind: string, name: string): Promise<Account> {
  const agent = await prisma.user.create({
    data: {
      email: customAgentEmail(`${kind}-${prefix}`.toLowerCase()), name, isAIAgent: true, aiAgentType: 'openclaw_worker',
      agentOwnerId: owner.id, agentKind: kind, aiAgentConfig: JSON.stringify({ registeredBy: owner.id }),
    },
    select: { id: true, email: true, isAIAgent: true },
  })
  agentIds.push(agent.id)
  return agent
}

const post = async (who: Account, route: 'claim' | 'handoff', taskId: string, body: unknown) => {
  Object.assign(caller, { id: who.id, email: who.email, isAIAgent: !!who.isAIAgent })
  const { POST } = route === 'claim'
    ? await import('@/app/api/v1/tasks/[id]/claim/route')
    : await import('@/app/api/v1/tasks/[id]/handoff/route')
  const request = new NextRequest('http://localhost/x', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer test' }, body: JSON.stringify(body),
  })
  const response = await POST(request, { params: Promise.resolve({ id: taskId }) } as never)
  return { status: response.status, body: await response.json() }
}

const notes = { finished: 'Built the export and its tests.', next: 'Review the diff.' }
const handOver = (who: Account, taskId: string, to: Account, extra: Record<string, unknown> = {}) =>
  post(who, 'handoff', taskId, { toAgent: to.id, ...notes, ...extra })
const claim = async (who: Account, taskId: string, extra: Record<string, unknown> = {}) =>
  expect((await post(who, 'claim', taskId, { action: 'claim', ...extra })).body.outcome).toBe('claimed')

const setWorkFrom = (agent: Account, agentWorkFrom: string) =>
  prisma.listMember.updateMany({ where: { listId, userId: agent.id }, data: { agentWorkFrom } })
const taskRow = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } })
const commentsOn = (taskId: string) => prisma.comment.findMany({ where: { taskId }, orderBy: { createdAt: 'asc' } })

/** A task Cathy filed, so the agent holding it did not create it: the case that was refused before. */
async function held(by: Account): Promise<string> {
  const { id } = await prisma.task.create({
    data: {
      title: `${prefix}-task`, creatorId: cathy.id, assigneeId: by.id, assigneeIds: [by.id], statusRole: 'ready',
      isPrivate: false, lists: { connect: { id: listId } },
    },
  })
  await claim(by, id)
  return id
}

beforeAll(async () => {
  prisma = await connectAppPrisma()
  jon = await person('Jon')
  cathy = await person('Cathy')
  jonsClaude = await agentOf(jon, 'claude', "Jon's Claude")
  jonsCodex = await agentOf(jon, 'codex', "Jon's Codex")
  cathysCopilot = await agentOf(cathy, 'copilot', "Cathy's Copilot")
})

beforeEach(async () => {
  const list = await prisma.taskList.create({
    data: {
      name: `${prefix}-list`, color: '#3b82f6', ownerId: jon.id,
      listMembers: { create: [cathy, jonsClaude, jonsCodex, cathysCopilot].map(({ id }) => ({ userId: id, role: 'member' })) },
    },
  })
  listId = list.id
})

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.user.deleteMany({ where: { id: { in: agentIds } } })
  await prisma.$disconnect()
})

describe('an agent hands its task to another agent (ADEV-1380)', () => {
  it('allowed: the claim is released, the task is Ready for the next agent, and the comment says what happened', async () => {
    await setWorkFrom(cathysCopilot, 'everyoneOnList')
    const taskId = await held(jonsClaude)

    const { status, body } = await handOver(jonsClaude, taskId, cathysCopilot)
    expect(status).toBe(200)
    expect(body).toMatchObject({
      taskId, outcome: 'handed_over',
      from: { id: jonsClaude.id }, to: { id: cathysCopilot.id, name: "Cathy's Copilot" },
      task: { statusRole: 'ready', assigneeId: cathysCopilot.id },
    })
    expect(await taskRow(taskId)).toMatchObject({
      statusRole: 'ready', assigneeId: cathysCopilot.id, assigneeIds: [cathysCopilot.id],
      claimHolderId: null, claimLeaseExpiresAt: null, claimWorkerId: null, claimStartedAt: null,
    })
    const comment = (await commentsOn(taskId)).at(-1)!
    expect(comment.authorId).toBe(jonsClaude.id)
    for (const said of ["Jon's Claude", "Cathy's Copilot", notes.finished, notes.next]) expect(comment.content).toContain(said)

    // The next agent can start, and the one that let go cannot act on it any more.
    await claim(cathysCopilot, taskId)
    expect((await handOver(jonsClaude, taskId, jonsCodex)).status).toBe(409)
  })

  it('refused by its owner\'s choice, and nothing is written', async () => {
    const taskId = await held(jonsClaude)
    const before = (await commentsOn(taskId)).length
    const { status, body } = await handOver(jonsClaude, taskId, cathysCopilot)
    expect(status).toBe(403)
    expect(body.code).toBe('AGENT_OWNER_ONLY')
    expect(await taskRow(taskId)).toMatchObject({ statusRole: 'doing', assigneeId: jonsClaude.id, claimHolderId: jonsClaude.id })
    expect(await commentsOn(taskId)).toHaveLength(before)
  })

  it('same owner: allowed while the other agent takes work from its owner only', async () => {
    const taskId = await held(jonsClaude)
    expect((await handOver(jonsClaude, taskId, jonsCodex)).status).toBe(200)
    expect(await taskRow(taskId)).toMatchObject({ statusRole: 'ready', assigneeId: jonsCodex.id })
  })

  it('takes the agent by address, and by the part before the @', async () => {
    const first = await held(jonsClaude)
    expect((await post(jonsClaude, 'handoff', first, { toAgent: jonsCodex.email, ...notes })).status).toBe(200)
    const second = await held(jonsClaude)
    expect((await post(jonsClaude, 'handoff', second, { toAgent: jonsCodex.email.split('@')[0], ...notes })).status).toBe(200)
  })

  it('not on the list: the same answer as for an agent that does not exist', async () => {
    await prisma.listMember.deleteMany({ where: { listId, userId: jonsCodex.id } })
    const taskId = await held(jonsClaude)
    const off = await handOver(jonsClaude, taskId, jonsCodex)
    const unknown = await post(jonsClaude, 'handoff', taskId, { toAgent: 'nobody-at-all', ...notes })
    expect(off).toMatchObject({ status: 404, body: { code: 'AGENT_NOT_ON_LIST' } })
    expect(unknown).toEqual(off)
    // A person is not an agent, on the list or not.
    expect((await handOver(jonsClaude, taskId, cathy)).status).toBe(404)
  })

  it('without holding the claim: refused, assigned or not', async () => {
    await setWorkFrom(cathysCopilot, 'everyoneOnList')
    const taskId = await held(jonsClaude)
    expect(await handOver(jonsCodex, taskId, cathysCopilot)).toMatchObject({ status: 409, body: { code: 'HANDOFF_NOT_HOLDER' } })

    await prisma.task.update({ where: { id: taskId }, data: { statusRole: 'ready' } })
    expect(await handOver(jonsClaude, taskId, cathysCopilot)).toMatchObject({ status: 409, body: { code: 'HANDOFF_NOT_HOLDER' } })
  })

  it('a claim held by one worker is not another worker\'s to hand over', async () => {
    const taskId = await held(jonsClaude)
    await prisma.task.update({ where: { id: taskId }, data: { claimWorkerId: 'mac/1' } })
    expect((await handOver(jonsClaude, taskId, jonsCodex, { workerId: 'cloud/2' })).status).toBe(409)
    expect((await handOver(jonsClaude, taskId, jonsCodex, { workerId: 'mac/1' })).status).toBe(200)
  })

  it('a person\'s key acts for their own agent and for nobody else\'s', async () => {
    await setWorkFrom(cathysCopilot, 'everyoneOnList')
    const taskId = await held(jonsClaude)
    // Open to everyone on the list is permission to give it work, not to act as it.
    await setWorkFrom(jonsClaude, 'everyoneOnList')
    expect((await handOver(cathy, taskId, cathysCopilot, { aiAgentId: jonsClaude.id })).status).toBe(403)
    expect((await handOver(cathy, taskId, cathysCopilot, { agentMailbox: jonsClaude.email.split('@')[0] })).status).toBe(403)
    expect((await handOver(jon, taskId, cathysCopilot)).status).toBe(403)

    expect((await handOver(jon, taskId, cathysCopilot, { agentMailbox: 'claude' })).status).toBe(200)
    expect((await commentsOn(taskId)).at(-1)!.authorId).toBe(jonsClaude.id)
  })

  it('needs what was finished and what is next, and one kind of handoff at a time', async () => {
    const taskId = await held(jonsClaude)
    expect((await handOver(jonsClaude, taskId, jonsCodex, { finished: ' ' })).status).toBe(400)
    expect((await handOver(jonsClaude, taskId, jonsCodex, { next: undefined })).status).toBe(400)
    expect((await handOver(jonsClaude, taskId, jonsCodex, { targetListId: listId })).status).toBe(400)
    expect((await handOver(jonsClaude, taskId, jonsClaude)).status).toBe(400)
    expect((await taskRow(taskId)).statusRole).toBe('doing')
  })
})

describe('agents passing one task back and forth (ADEV-1380)', () => {
  const pass = async (taskId: string, times: number, from = jonsClaude, to = jonsCodex) => {
    for (let i = 0; i < times; i++) {
      expect((await handOver(from, taskId, to)).body.outcome).toBe('handed_over')
      await claim(to, taskId)
      ;[from, to] = [to, from]
    }
    return { holder: from, other: to }
  }

  it('gives it to a person after four, with the last notes kept', async () => {
    const taskId = await held(jonsClaude)
    const { holder, other } = await pass(taskId, 4)
    const { status, body } = await handOver(holder, taskId, other)
    expect(status).toBe(200)
    expect(body).toMatchObject({ outcome: 'needs_person', to: { id: jon.id }, task: { statusRole: null, assigneeId: jon.id } })
    expect(await taskRow(taskId)).toMatchObject({
      statusRole: null, assigneeId: jon.id, assigneeIds: [jon.id], claimHolderId: null, attentionReason: 'agent_wake_capped',
    })
    const comment = (await commentsOn(taskId)).at(-1)!
    expect(comment.content).toContain(notes.finished)
    expect(comment.content).toContain(notes.next)
  })

  it.each([
    ['comment', (taskId: string) => prisma.comment.create({ data: { taskId, authorId: cathy.id, content: 'Keep going.' } })],
    ['edit', (taskId: string) => prisma.taskEvent.create({ data: { taskId, actorId: cathy.id, actorType: 'user', kind: 'priority_changed' } })],
  ])('starts counting again after a person\'s %s', async (_what, act) => {
    const taskId = await held(jonsClaude)
    const { holder, other } = await pass(taskId, 4)
    await act(taskId)
    expect((await handOver(holder, taskId, other)).body.outcome).toBe('handed_over')
  })

  it('an agent\'s own comments do not', async () => {
    const taskId = await held(jonsClaude)
    const { holder, other } = await pass(taskId, 4)
    await prisma.comment.create({ data: { taskId, authorId: holder.id, content: 'Still on it.' } })
    expect((await handOver(holder, taskId, other)).body.outcome).toBe('needs_person')
  })
})
