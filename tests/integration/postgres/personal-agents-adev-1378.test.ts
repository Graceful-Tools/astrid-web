/**
 * ADEV-1378: two people on one list with a Claude each, through every write path that sets an
 * assignee. On a real Postgres, so the migration's defaults, the owner column and the list roles
 * the rule reads are the real ones.
 *
 * Jon owns the list. Cathy is an admin of it, because the rule makes no exception for admins.
 */
import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentEmail, customAgentEmail } from '@/lib/brand/agent-emails'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/** Who the routes think is calling. Authentication is not what this file is about. */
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

let prisma: PrismaClient
const prefix = runPrefix('personal-agents')
const agentIds: string[] = []

interface Person { id: string; email: string }
let jon: Person
let cathy: Person
let dan: Person
let jonsClaude: { id: string; email: string }
let cathysClaude: { id: string; email: string }
let sharedClaude: { id: string }
let listId = ''

const as = (person: Person) => { caller.userId = person.id; caller.email = person.email }

async function person(name: string): Promise<Person> {
  const email = `${prefix}-${name.toLowerCase()}@example.test`
  return prisma.user.create({ data: { email, name }, select: { id: true, email: true } })
}

async function claudeOf(owner: Person, name: string) {
  const agent = await prisma.user.create({
    data: {
      email: customAgentEmail(`claude-${prefix}-${name}`.toLowerCase()), name, isAIAgent: true, aiAgentType: 'openclaw_worker',
      agentOwnerId: owner.id, agentKind: 'claude',
      aiAgentConfig: JSON.stringify({ registeredBy: owner.id }),
    },
    select: { id: true, email: true },
  })
  agentIds.push(agent.id)
  return agent
}

const setWorkFrom = (agentId: string, agentWorkFrom: string, onList = listId) =>
  prisma.listMember.updateMany({ where: { listId: onList, userId: agentId }, data: { agentWorkFrom } })

async function createAs(actor: Person, input: Record<string, unknown>) {
  const { createTaskWithSideEffects } = await import('@/services/task.service')
  return createTaskWithSideEffects({
    input: { title: `${prefix}-task`, listIds: [listId], isPrivate: false, ...input } as never,
    actorId: actor.id,
    requireAssigneeListMembership: true,
  })
}

async function updateAs(actor: Person, taskId: string, intent: Record<string, unknown>) {
  const { updateTaskWithSideEffects } = await import('@/services/task.service')
  const existingTask = await prisma.task.findUniqueOrThrow({ where: { id: taskId }, include: { lists: { include: { listMembers: true } } } })
  return updateTaskWithSideEffects({
    taskId, intent, actorId: actor.id, existingTask, requireAssigneeListMembership: true,
  } as never)
}

async function newTask(actor: Person, input: Record<string, unknown> = {}): Promise<string> {
  const created = await createAs(actor, { assigneeId: null, ...input })
  if (!created.ok) throw new Error(created.error)
  return created.task.id
}

const json = (method: string, body?: unknown) =>
  new NextRequest('http://localhost/x', {
    method,
    headers: { 'content-type': 'application/json', authorization: 'Bearer test' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
const at = <T extends Record<string, string>>(params: T) => ({ params: Promise.resolve(params) }) as never

beforeAll(async () => {
  prisma = await connectAppPrisma()
  jon = await person('Jon')
  cathy = await person('Cathy')
  dan = await person('Dan')
  jonsClaude = await claudeOf(jon, 'jon')
  cathysClaude = await claudeOf(cathy, 'cathy')
  sharedClaude = await prisma.user.upsert({
    where: { email: agentEmail('claude') },
    update: { isAIAgent: true, isActive: true },
    create: { email: agentEmail('claude'), name: 'Claude', isAIAgent: true, aiAgentType: 'claude_agent' },
    select: { id: true },
  })
})

beforeEach(async () => {
  const list = await prisma.taskList.create({
    data: {
      name: `${prefix}-list`, color: '#3b82f6', ownerId: jon.id,
      listMembers: {
        create: [
          { userId: cathy.id, role: 'admin' },
          { userId: dan.id, role: 'member' },
          { userId: jonsClaude.id, role: 'member' },
          { userId: cathysClaude.id, role: 'member' },
        ],
      },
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

describe('the migration (ADEV-1378)', () => {
  it('makes an agent added from now on "only me"', async () => {
    const rows = await prisma.listMember.findMany({ where: { listId, userId: jonsClaude.id } })
    expect(rows[0].agentWorkFrom).toBe('onlyMe')
  })
})

describe('giving a personal agent work (ADEV-1378)', () => {
  it('create: its owner may, a list admin may not', async () => {
    expect((await createAs(jon, { assigneeId: jonsClaude.id })).ok).toBe(true)
    const refused = await createAs(cathy, { assigneeId: jonsClaude.id })
    expect(refused).toMatchObject({ ok: false, status: 403, code: 'AGENT_OWNER_ONLY' })
    expect((refused as { error: string }).error).toBe('Only Jon can give work to this agent')
  })

  it('create: a list owner gets no exception either', async () => {
    expect(await createAs(jon, { assigneeId: cathysClaude.id })).toMatchObject({ ok: false, status: 403, code: 'AGENT_OWNER_ONLY' })
  })

  it('create: everybody who can edit may, once its owner says everyone on this list', async () => {
    await setWorkFrom(jonsClaude.id, 'everyoneOnList')
    expect((await createAs(cathy, { assigneeId: jonsClaude.id })).ok).toBe(true)
    expect((await createAs(dan, { assigneeId: jonsClaude.id })).ok).toBe(true)
  })

  it('create: on no list, only its owner', async () => {
    expect((await createAs(jon, { listIds: [], assigneeId: jonsClaude.id })).ok).toBe(true)
    expect(await createAs(cathy, { listIds: [], assigneeId: jonsClaude.id })).toMatchObject({ ok: false, status: 403 })
  })

  it('does not name the owner of an agent that is not on the list', async () => {
    const own = await prisma.taskList.create({ data: { name: `${prefix}-dans`, color: '#3b82f6', ownerId: dan.id } })
    const refused = await createAs(dan, { listIds: [own.id], assigneeId: jonsClaude.id })
    expect(refused).toMatchObject({ ok: false, status: 403, error: 'Only its owner can give work to this agent' })
  })

  it('update: the same answer, and somebody else may still save a task it already holds', async () => {
    const taskId = await newTask(cathy)
    expect(await updateAs(cathy, taskId, { assigneeId: jonsClaude.id })).toMatchObject({ ok: false, status: 403, code: 'AGENT_OWNER_ONLY' })
    expect((await updateAs(jon, taskId, { assigneeId: jonsClaude.id })).ok).toBe(true)
    // Clients send the whole task back, assignee included.
    expect((await updateAs(cathy, taskId, { title: `${prefix}-renamed`, assigneeId: jonsClaude.id })).ok).toBe(true)
  })

  it('batch copy: the same answer', async () => {
    const { batchCopyTask } = await import('@/lib/task-batch-copy')
    const taskId = await newTask(cathy)
    const copy = (actor: Person) =>
      batchCopyTask({ userId: actor.id, taskId, targetListIds: [listId], assigneeId: jonsClaude.id, assigneeProvided: true })
    expect(await copy(cathy)).toMatchObject({ ok: false, status: 403, code: 'AGENT_OWNER_ONLY' })
    expect((await copy(jon)).ok).toBe(true)
  })

  it('handoff: the same answer', async () => {
    const { handoffTask } = await import('@/services/task-handoff.service')
    const half = async (actor: Person) =>
      handoffTask({ sourceTaskId: await newTask(actor), targetListId: listId, title: `${prefix}-half`, assigneeId: jonsClaude.id, actorId: actor.id })
    expect(await half(cathy)).toMatchObject({ ok: false, status: 403, code: 'AGENT_OWNER_ONLY' })
    expect((await half(jon)).ok).toBe(true)
  })

  it('the shared Claude keeps its own rule', async () => {
    const { authorizeAssigneeChange } = await import('@/services/assignee-authorization')
    const may = (actor: Person) => authorizeAssigneeChange({
      assigneeId: sharedClaude.id, actorId: actor.id, task: { id: 't', creatorId: jon.id }, targetListIds: [listId], requireListMembership: true,
    })
    expect((await may(cathy)).ok).toBe(true)
    expect((await may(dan)).ok).toBe(false)
  })
})

describe('an agent registered before the columns (ADEV-1378)', () => {
  it('is its registrant\'s, read from the config text', async () => {
    const legacy = await prisma.user.create({
      data: {
        email: customAgentEmail(`${prefix}-legacy`), name: 'legacy (Custom Agent)', isAIAgent: true, aiAgentType: 'openclaw_worker',
        aiAgentConfig: JSON.stringify({ registeredBy: jon.id, agentName: 'legacy' }),
      },
    })
    agentIds.push(legacy.id)
    // As the migration leaves a row that was there: everyone on this list.
    await prisma.listMember.create({ data: { listId, userId: legacy.id, role: 'member', agentWorkFrom: 'everyoneOnList' } })
    expect((await createAs(cathy, { assigneeId: legacy.id })).ok).toBe(true)
    await setWorkFrom(legacy.id, 'onlyMe')
    expect((await createAs(cathy, { assigneeId: legacy.id })).ok).toBe(false)
    expect((await createAs(jon, { assigneeId: legacy.id })).ok).toBe(true)
  })
})

describe('a list\'s default assignee (ADEV-1378)', () => {
  const putList = async (actor: Person, body: unknown) => {
    as(actor)
    const { PUT } = await import('@/app/api/v1/lists/[id]/route')
    return PUT(json('PUT', body), at({ id: listId }))
  }

  it('v1 update: only somebody who may give it work can make it the default', async () => {
    const refused = await putList(cathy, { defaultAssigneeId: jonsClaude.id })
    expect(refused.status).toBe(403)
    expect((await refused.json()).code).toBe('AGENT_OWNER_ONLY')
    expect((await putList(jon, { defaultAssigneeId: jonsClaude.id })).status).toBe(200)
    // Unchanged, in a whole-list save by somebody else: not asked again.
    expect((await putList(cathy, { name: `${prefix}-list`, defaultAssigneeId: jonsClaude.id })).status).toBe(200)
  })

  it('does not hand it a task from somebody it does not take work from', async () => {
    await prisma.taskList.update({ where: { id: listId }, data: { defaultAssigneeId: jonsClaude.id } })
    const byJon = await createAs(jon, {})
    const byCathy = await createAs(cathy, {})
    expect(byJon.ok && byJon.task.assigneeId).toBe(jonsClaude.id)
    expect(byCathy.ok).toBe(true)
    expect(byCathy.ok && byCathy.task.assigneeId).toBeNull()
  })

  it('v1 and legacy create: nobody starts a list with somebody else\'s agent', async () => {
    as(cathy)
    const v1 = await import('@/app/api/v1/lists/route')
    const legacy = await import('@/app/api/lists/route')
    const name = `${prefix}-new`
    for (const POST of [v1.POST, legacy.POST] as Array<(req: NextRequest, ctx: never) => Promise<Response>>) {
      expect((await POST(json('POST', { name, defaultAssigneeId: jonsClaude.id }), at({}))).status).toBe(403)
      expect((await POST(json('POST', { name, memberIds: [jonsClaude.id] }), at({}))).status).toBe(403)
      expect((await POST(json('POST', { name, memberIds: [cathysClaude.id] }), at({}))).status).toBeLessThan(300)
    }
    expect((await legacy.POST(json('POST', { name, adminIds: [jonsClaude.id] }))).status).toBe(403)
    expect((await legacy.POST(json('POST', { name, memberEmails: [jonsClaude.email] }))).status).toBe(403)
  })
})

describe('putting an agent on a list (ADEV-1378)', () => {
  const add = async (actor: Person, body: unknown, surface: 'v1' | 'legacy' = 'v1') => {
    as(actor)
    const route = surface === 'v1'
      ? await import('@/app/api/v1/lists/[id]/members/route')
      : await import('@/app/api/lists/[id]/members/route')
    return route.POST(json('POST', body), at({ id: listId }))
  }

  it.each(['v1', 'legacy'] as const)('%s: a member may add their own, as a member only', async surface => {
    const dans = await claudeOf(dan, `dan-${surface}`)
    expect((await add(dan, { email: dans.email, role: 'admin' }, surface)).status).toBe(403)
    expect((await add(dan, { email: dans.email }, surface)).status).toBe(200)
    const row = await prisma.listMember.findFirstOrThrow({ where: { listId, userId: dans.id } })
    expect(row).toMatchObject({ role: 'member', agentWorkFrom: 'onlyMe' })
  })

  it.each(['v1', 'legacy'] as const)('%s: an admin may not add somebody else\'s', async surface => {
    await prisma.listMember.deleteMany({ where: { listId, userId: jonsClaude.id } })
    const refused = await add(cathy, { email: jonsClaude.email }, surface)
    expect(refused.status).toBe(403)
    expect((await refused.json()).code).toBe('AGENT_NOT_YOURS')
    expect(await prisma.listMember.count({ where: { listId, userId: jonsClaude.id } })).toBe(0)
  })

  it('a member still may not add people', async () => {
    const stranger = await person(`Stranger${Date.now()}`)
    expect((await add(dan, { email: stranger.email })).status).toBe(403)
  })

  it('a member may take their own off again, and nobody else\'s', async () => {
    const dans = await claudeOf(dan, 'dan-leaves')
    await add(dan, { email: dans.email })
    const { DELETE } = await import('@/app/api/v1/lists/[id]/members/[userId]/route')
    as(dan)
    expect((await DELETE(json('DELETE'), at({ id: listId, userId: jonsClaude.id }))).status).toBe(403)
    expect((await DELETE(json('DELETE'), at({ id: listId, userId: dans.id }))).status).toBe(200)
  })
})

describe('registering and changing an agent (ADEV-1378)', () => {
  const register = async (actor: Person, body: unknown) => {
    as(actor)
    const { POST } = await import('@/app/api/v1/custom-agents/register/route')
    const response = await POST(json('POST', body), at({}))
    const answer = await response.json()
    if (answer.agent) agentIds.push(answer.agent.id)
    return { status: response.status, body: answer }
  }
  const agentsOf = async (actor: Person) => {
    as(actor)
    const { GET } = await import('@/app/api/v1/custom-agents/agents/route')
    return (await (await GET(json('GET'), at({}))).json()).agents as Array<Record<string, any>>
  }
  const patch = async (actor: Person, id: string, body: unknown) => {
    as(actor)
    const { PATCH } = await import('@/app/api/v1/custom-agents/agents/[id]/route')
    return PATCH(json('PATCH', body), at({ id }))
  }

  it('takes a kind, gives the rule\'s name and an address nobody chose', async () => {
    const one = await register(dan, { kind: 'copilot', listIds: [listId] })
    const two = await register(cathy, { kind: 'copilot' })
    expect(one.status).toBe(201)
    expect(one.body.agent).toMatchObject({ name: "Dan's Copilot", kind: 'copilot', ownerId: dan.id })
    expect(two.body.agent.name).toBe("Cathy's Copilot")
    expect(one.body.agent.email).not.toBe(two.body.agent.email)
    // A member put it on the list; its owner alone gives it work until they say otherwise.
    expect(await prisma.listMember.findFirst({ where: { listId, userId: one.body.agent.id } })).toMatchObject({ role: 'member', agentWorkFrom: 'onlyMe' })
    expect((await register(dan, { kind: 'toaster' })).status).toBe(400)
  })

  it('lets its owner rename it and open it to one list, and nobody else', async () => {
    const { body } = await register(dan, { kind: 'claude', listIds: [listId] })
    const id = body.agent.id as string
    expect((await patch(cathy, id, { name: 'Mine now' })).status).toBe(404)
    expect((await patch(dan, id, { name: 'Night shift', workFrom: { [listId]: 'everyoneOnList' } })).status).toBe(200)
    const mine = (await agentsOf(dan)).find(agent => agent.id === id)!
    expect(mine).toMatchObject({ name: 'Night shift', kind: 'claude', ownerId: dan.id, lists: [{ id: listId, workFrom: 'everyoneOnList' }] })
    expect((await createAs(cathy, { assigneeId: id })).ok).toBe(true)

    expect((await patch(dan, id, { workFrom: { [listId]: 'anyone' } })).status).toBe(400)
    expect((await patch(dan, id, { workFrom: { nowhere: 'onlyMe' } })).status).toBe(400)
    expect((await patch(dan, id, { name: null })).status).toBe(200)
    expect((await agentsOf(dan)).find(agent => agent.id === id)!.name).toBe("Dan's Claude")
  })
})

describe('asking for `claude` (ADEV-1378)', () => {
  const queue = async (actor: { id: string }, agent = 'claude', extra: Record<string, unknown> = {}) => {
    const { buildAgentQueue } = await import('@/lib/agent-queue')
    return buildAgentQueue({ agent, userId: actor.id, listId, ...extra })
  }
  const ready = async (assigneeId: string | null, title = 'ready') =>
    (await prisma.task.create({
      data: { title: `${prefix}-${title}`, creatorId: jon.id, assigneeId, assigneeIds: assigneeId ? [assigneeId] : [], statusRole: 'ready', isPrivate: false, lists: { connect: { id: listId } } },
    })).id
  const claim = async (actor: Person, taskId: string, body: Record<string, unknown>) => {
    as(actor)
    const { POST } = await import('@/app/api/v1/tasks/[id]/claim/route')
    const response = await POST(json('POST', body), at({ id: taskId }))
    return { status: response.status, body: await response.json() }
  }

  it('gives each person their own Claude\'s work first, then the shared one\'s', async () => {
    const shared = await ready(sharedClaude.id, 'shared')
    const forJon = await ready(jonsClaude.id, 'jon')
    const forCathy = await ready(cathysClaude.id, 'cathy')
    const jons = await queue(jon)
    expect(jons.queue.map(task => task.id)).toEqual([forJon, shared])
    expect(jons.queue[0].agent).toMatchObject({ id: jonsClaude.id })
    expect(jons.queue[1].agent).toBeUndefined()
    expect(jons.agent.mailbox).toBe('claude')
    expect((await queue(cathy)).queue.map(task => task.id)).toEqual([forCathy, shared])
    // Dan has none in this list's sense that holds work: the shared Claude, as before.
    expect((await queue(dan)).queue.map(task => task.id)).toEqual([shared])
    // The agent's own key, asking for its kind, is itself.
    expect((await queue(jonsClaude)).queue.map(task => task.id)).toEqual([forJon])
  })

  it('claims a task as the agent it is assigned to, and only its owner may', async () => {
    const forJon = await ready(jonsClaude.id)
    await setWorkFrom(jonsClaude.id, 'everyoneOnList')
    expect((await claim(cathy, forJon, { action: 'claim', agentMailbox: 'claude' })).body.outcome).not.toBe('claimed')
    const mailbox = jonsClaude.email.split('@')[0]
    expect((await claim(cathy, forJon, { action: 'claim', agentMailbox: mailbox })).status).toBe(403)
    expect((await claim(jon, forJon, { action: 'claim', agentMailbox: 'claude' })).body.outcome).toBe('claimed')
    expect(await prisma.task.findUnique({ where: { id: forJon } })).toMatchObject({ assigneeId: jonsClaude.id, statusRole: 'doing' })
    expect((await claim(jon, forJon, { action: 'heartbeat', agentMailbox: 'claude' })).body.outcome).toBe('renewed')
  })

  it('claim-fixall: the same agent takes it, and hears the answer to its own question', async () => {
    const { claimFixallTask } = await import('@/services/fixall-claim.service')
    const forJon = await ready(jonsClaude.id)
    const ask = (actor: Person) => claimFixallTask(forJon, { action: 'ready', agent: 'claude', commentWatermark: null, listId } as never, { actorUserId: actor.id })
    expect((await ask(cathy)).status).toBe('conflict')
    expect(await ask(jon)).toEqual({ status: 'claimed', assigneeEmail: jonsClaude.email })

    await prisma.task.update({ where: { id: forJon }, data: { statusRole: null, assigneeId: jon.id, assigneeIds: [jon.id] } })
    const asked = new Date(Date.now() - 60_000)
    await prisma.comment.create({ data: { taskId: forJon, authorId: jonsClaude.id, content: 'Which one?\nAGENT-HANDBACK: claude', createdAt: asked, updatedAt: asked } })
    await prisma.comment.create({ data: { taskId: forJon, authorId: jon.id, content: 'The first.' } })
    const item = (await queue(jon)).attention.tasks.find(task => task.id === forJon)!
    expect(item).toMatchObject({ agent: { id: jonsClaude.id }, resume: { assigneeId: jon.id } })
    const resumed = await claimFixallTask(forJon, { action: 'resume', agent: 'claude', resume: item.resume, commentWatermark: item.resume!.commentWatermark } as never, { actorUserId: jon.id })
    expect(resumed).toEqual({ status: 'claimed', assigneeEmail: jonsClaude.email })
  })

  it('signs a comment as the agent the task is assigned to', async () => {
    const { resolveAgentAuthor } = await import('@/lib/ai-agent-author')
    const forJon = await ready(jonsClaude.id)
    const shared = await ready(sharedClaude.id)
    expect(await resolveAgentAuthor({ userId: jon.id }, sharedClaude.id, forJon)).toMatchObject({ ok: true, authorId: jonsClaude.id })
    expect(await resolveAgentAuthor({ userId: jon.id }, sharedClaude.id, shared)).toMatchObject({ ok: true, authorId: sharedClaude.id })
    expect(await resolveAgentAuthor({ userId: cathy.id }, sharedClaude.id, forJon)).toMatchObject({ ok: true, authorId: sharedClaude.id })
  })

  it('sends unassigned work to the agent a routing rule names', async () => {
    const open = await ready(null)
    const mailbox = jonsClaude.email.split('@')[0]
    await prisma.taskList.update({ where: { id: listId }, data: { orchestrationPolicy: { routing: { assignTo: mailbox } } } })
    expect((await queue(cathy, 'claude', { includeUnassigned: true })).queue).toEqual([])
    expect((await queue(jon, 'claude', { includeUnassigned: true })).queue.map(task => task.id)).toEqual([open])
    expect((await claim(jon, open, { action: 'claim', agentMailbox: 'claude' })).body.outcome).toBe('claimed')
    expect(await prisma.task.findUnique({ where: { id: open } })).toMatchObject({ assigneeId: jonsClaude.id })
  })

  it('leaves unassigned work with the shared Claude when no rule names one', async () => {
    const open = await ready(null)
    const answer = await queue(jon, 'claude', { includeUnassigned: true })
    expect(answer.queue.map(task => task.id)).toEqual([open])
    expect(answer.queue[0].agent).toBeUndefined()
  })
})

describe('/users/search (ADEV-1378)', () => {
  it('says whose each agent is, its kind, and whether the caller may assign it', async () => {
    as(cathy)
    const { GET } = await import('@/app/api/v1/users/search/route')
    const response = await GET(new NextRequest(`http://localhost/api/v1/users/search?listIds=${listId}&includeAIAgents=true`, { headers: { authorization: 'Bearer test' } }), at({}))
    const { users } = await response.json() as { users: Array<Record<string, any>> }
    const row = (id: string) => users.find(user => user.id === id)
    expect(row(cathysClaude.id)).toMatchObject({ agent: { kind: 'claude', owner: { id: cathy.id, name: 'Cathy' }, isMine: true, canAssign: true } })
    expect(row(jonsClaude.id)).toMatchObject({
      agent: {
        kind: 'claude', owner: { id: jon.id, name: 'Jon' }, isMine: false, canAssign: false,
        name: { key: 'agents.personal.name', owner: 'Jon', agent: 'Claude' },
        reason: { code: 'ownerOnly', key: 'agents.personal.only_owner', owner: 'Jon' },
      },
    })
    expect(row(cathy.id)).not.toHaveProperty('agent')
  })

  it('gives the full name when two people on the list share a first name', async () => {
    const ada = await person('Drill Ada')
    const ben = await person('Drill Ben')
    const claudes = [await claudeOf(ada, 'drill-ada'), await claudeOf(ben, 'drill-ben')]
    await prisma.listMember.createMany({
      data: [ada, ben, ...claudes].map(({ id }) => ({ listId, userId: id, role: 'member' })),
    })
    as(ada)
    const { GET } = await import('@/app/api/v1/users/search/route')
    const response = await GET(new NextRequest(`http://localhost/api/v1/users/search?listIds=${listId}&includeAIAgents=true`, { headers: { authorization: 'Bearer test' } }), at({}))
    const { users } = await response.json() as { users: Array<Record<string, any>> }
    expect(claudes.map(({ id }) => users.find(user => user.id === id)?.agent.name.owner)).toEqual(['Drill Ada', 'Drill Ben'])
  })
})
