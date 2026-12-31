/**
 * AWTD-1686 — handoff as a command: file the other half on another list, and get the task back
 * when it is done.
 *
 * The bug it fixes: adding a blocker unassigns the source (Waiting rule R2), so when the other half
 * completed the source woke to Ready with NOBODY on it, and the agent that started the work lost it.
 * Under test is the round trip — handoff, the half completing, the source waking back to its
 * holder — against an in-memory fake of the two tables, with the real Waiting rules
 * (lib/waiting-rules.ts, the TypeScript mirror of astrid-core R8) deciding.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  tasks: new Map<string, any>(),
  edges: [] as Array<{ blockedTaskId: string; blockingTaskId: string; createdAt: Date; createdById?: string }>,
  nextId: 1,
  visibleLists: new Set<string>(['win-board']),
  comments: [] as Array<Record<string, any>>,
  /** The lists the created half is on: who reads it, beyond its creator. */
  halfLists: [] as Array<Record<string, any>>,
}))

const createTaskWithSideEffects = vi.hoisted(() => vi.fn())
const dispatchAgentAssignment = vi.hoisted(() => vi.fn(async () => {}))
const recordTaskEvents = vi.hoisted(() => vi.fn(async () => {}))
const wakeAgentsForTaskWrite = vi.hoisted(() => vi.fn(async () => {}))

function matchesTask(task: any, where: Record<string, any>): boolean {
  for (const key of ['id', 'statusRole', 'completed', 'assigneeId', 'dueDateTime'] as const) {
    if (where[key] !== undefined && (task[key] ?? null) !== where[key]) return false
  }
  return true
}

function pick(row: any, select?: Record<string, any>) {
  if (!row) return null
  if (!select) return { ...row }
  return Object.fromEntries(Object.keys(select).map(key => [key, row[key] ?? null]))
}

vi.mock('@/lib/prisma', () => ({
  prisma: {
    taskDependency: {
      findMany: vi.fn(async ({ where, select }: any) =>
        db.edges
          .filter(edge =>
            (where.blockedTaskId === undefined || edge.blockedTaskId === where.blockedTaskId) &&
            (where.blockingTaskId === undefined ||
              (where.blockingTaskId.in ? where.blockingTaskId.in.includes(edge.blockingTaskId) : edge.blockingTaskId === where.blockingTaskId)))
          .map(edge => ({
            ...(select.createdBy && edge.createdById
              ? { createdBy: { id: edge.createdById, name: 'Claude Agent', isAIAgent: true } }
              : {}),
            ...(select.blockingTaskId ? { blockingTaskId: edge.blockingTaskId } : {}),
            ...(select.blockedTaskId ? { blockedTaskId: edge.blockedTaskId } : {}),
            ...(select.blockingTask ? { blockingTask: { ...db.tasks.get(edge.blockingTaskId) } } : {}),
            ...(select.blockedTask ? { blockedTask: { ...db.tasks.get(edge.blockedTaskId) } } : {}),
          })),
      ),
      findUnique: vi.fn(async ({ where }: any) => {
        const key = where.blockedTaskId_blockingTaskId
        return db.edges.some(e => e.blockedTaskId === key.blockedTaskId && e.blockingTaskId === key.blockingTaskId)
          ? { id: 'edge' }
          : null
      }),
      create: vi.fn(async ({ data }: any) => {
        db.edges.push({ ...data, createdAt: new Date() })
        return data
      }),
    },
    task: {
      findUnique: vi.fn(async ({ where, select }: any) => pick(db.tasks.get(where.id), select)),
      updateMany: vi.fn(async ({ where, data }: any) => {
        let count = 0
        for (const task of db.tasks.values()) {
          if (matchesTask(task, where)) {
            Object.assign(task, data)
            count += 1
          }
        }
        return { count }
      }),
      update: vi.fn(async ({ where, data }: any) => Object.assign(db.tasks.get(where.id), data)),
      findMany: vi.fn(async () => []),
    },
    comment: {
      create: vi.fn(async ({ data }: any) => {
        db.comments.push({ ...data })
        return data
      }),
      findMany: vi.fn(async ({ where }: any) =>
        db.comments.filter(
          c => where.taskId.in.includes(c.taskId) && c.systemEventType === where.systemEventType && c.authorId === where.authorId,
        ),
      ),
    },
    taskList: {
      findMany: vi.fn(async ({ where }: any) => where.id.in.filter((id: string) => db.visibleLists.has(id)).map((id: string) => ({ id }))),
    },
    user: {
      findUnique: vi.fn(async () => ({ locale: 'en', name: 'Claude Agent', email: 'agent@example.test' })),
      // Whoever is asked about here is an agent: it is told a task's lists though it can open none (ADEV-1623).
      findMany: vi.fn(async ({ where }: any) => where.id.in.map((id: string) => ({ id }))),
    },
  },
}))
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: vi.fn(), sendEventToUser: vi.fn() }))
vi.mock('@/lib/redis', () => ({
  isRedisAvailable: vi.fn(async () => false),
  RedisCache: { del: vi.fn(), keys: { userTasks: (id: string) => `tasks:${id}` } },
}))
vi.mock('@/lib/notification-store', () => ({ persistNotifications: vi.fn(async () => 0) }))
vi.mock('@/lib/task-events', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordTaskEvents,
}))
vi.mock('@/lib/tasks/v1-task-shape', () => ({ loadV1TaskForEvent: vi.fn(async () => undefined) }))
vi.mock('@/lib/tasks/cancel-active-coding-workflow', () => ({ cancelActiveCodingWorkflow: vi.fn(async () => {}) }))
vi.mock('@/services/agent-assignment-dispatch', () => ({ dispatchAgentAssignment }))
vi.mock('@/lib/agent-wake', () => ({ wakeAgentsForTaskWrite }))
const postHandoffResultComment = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/services/handoff-result-comment', () => ({ postHandoffResultComment }))
vi.mock('@/services/task.service', () => ({
  createTaskWithSideEffects,
  getTaskForUser: vi.fn(async (id: string) => ({ ok: true, task: { ...db.tasks.get(id) } })),
}))

function seedTask(id: string, fields: Record<string, unknown> = {}) {
  db.tasks.set(id, {
    id,
    title: id,
    statusRole: null,
    completed: false,
    dueDateTime: null,
    isAllDay: false,
    assigneeId: null,
    assigneeIds: [],
    creatorId: 'u-jon',
    handoffReturnAssigneeId: null,
    ...fields,
    // The access rule refuses a list loaded without its members, so every seeded list has them.
    lists: ((fields.lists ?? []) as Array<Record<string, any>>).map(list => ({ listMembers: [], project: null, ...list })),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  db.tasks.clear()
  db.edges = []
  db.comments = []
  db.halfLists = []
  db.nextId = 1
  db.visibleLists = new Set(['win-board'])
  // The real create is the target list's permission check; here it files the half as asked.
  createTaskWithSideEffects.mockImplementation(async ({ input }: any) => {
    const id = `half-${db.nextId++}`
    seedTask(id, { title: input.title, statusRole: input.statusRole, assigneeId: input.assigneeId ?? null, listIds: input.listIds, lists: db.halfLists })
    return { ok: true, task: { ...db.tasks.get(id) }, idempotent: false }
  })
})

const AGENT = 'ai-agent-claude'

describe('AWTD-1686 handoff', () => {
  it('files the half Ready on the target list and parks the source in Waiting on it, remembering its holder', async () => {
    seedTask('src', { statusRole: 'doing', assigneeId: AGENT, assigneeIds: [AGENT] })
    const { handoffTask } = await import('@/services/task-handoff.service')

    const result = await handoffTask({ sourceTaskId: 'src', targetListId: 'ios-board', title: '[ios] the other half', actorId: AGENT, actorType: 'agent' })

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(createTaskWithSideEffects).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ listIds: ['ios-board'], statusRole: 'ready', assigneeId: null, title: '[ios] the other half' }),
        actorId: AGENT,
      }),
    )
    expect(db.edges).toEqual([expect.objectContaining({ blockedTaskId: 'src', blockingTaskId: result.half.id })])
    const source = db.tasks.get('src')
    expect(source.statusRole).toBe('waiting')
    expect(source.assigneeId).toBeNull()
    expect(source.handoffReturnAssigneeId).toBe(AGENT)
    expect(result.returnAssigneeId).toBe(AGENT)
  })

  it('the half completing wakes the source to Ready, assigned back to the agent that handed it off', async () => {
    seedTask('src', { statusRole: 'doing', assigneeId: AGENT, assigneeIds: [AGENT] })
    const { handoffTask } = await import('@/services/task-handoff.service')
    const { promoteUnblockedDependents } = await import('@/services/task-dependency.service')
    const result = await handoffTask({ sourceTaskId: 'src', targetListId: 'ios-board', title: 'half', actorId: AGENT, actorType: 'agent' })
    if (!result.ok) throw new Error('handoff refused')

    db.tasks.get(result.half.id).completed = true
    const { promoted } = await promoteUnblockedDependents({ blockingTaskId: result.half.id, actorId: 'u-ios-agent', blockerCompleted: true })

    expect(promoted).toEqual(['src'])
    const source = db.tasks.get('src')
    expect(source.statusRole).toBe('ready')
    // In the agent's own queue — no includeUnassigned needed.
    expect(source.assigneeId).toBe(AGENT)
    expect(source.assigneeIds).toEqual([AGENT])
    expect(source.handoffReturnAssigneeId).toBeNull()
    expect(dispatchAgentAssignment).toHaveBeenCalledWith(expect.objectContaining({ taskId: 'src', assigneeId: AGENT }))
    // ADEV-558: the woken source is told what the half left behind.
    expect(postHandoffResultComment).toHaveBeenCalledWith({ sourceTaskId: 'src', halfTaskIds: [result.half.id], holderId: AGENT })
  })

  it('ADEV-558: a plain blocker waking a task with nobody to return to posts no handoff result', async () => {
    seedTask('src', { statusRole: 'doing', assigneeId: AGENT, assigneeIds: [AGENT] })
    const { handoffTask } = await import('@/services/task-handoff.service')
    const { promoteUnblockedDependents } = await import('@/services/task-dependency.service')
    const result = await handoffTask({ sourceTaskId: 'src', targetListId: 'ios-board', title: 'half', actorId: AGENT })
    if (!result.ok) throw new Error('handoff refused')
    Object.assign(db.tasks.get('src'), { assigneeId: 'u-jon', assigneeIds: ['u-jon'] })
    db.tasks.get(result.half.id).completed = true
    await promoteUnblockedDependents({ blockingTaskId: result.half.id, blockerCompleted: true })
    expect(postHandoffResultComment).not.toHaveBeenCalled()
  })

  it('somebody assigned during the wait keeps it', async () => {
    seedTask('src', { statusRole: 'doing', assigneeId: AGENT, assigneeIds: [AGENT] })
    const { handoffTask } = await import('@/services/task-handoff.service')
    const { promoteUnblockedDependents } = await import('@/services/task-dependency.service')
    const result = await handoffTask({ sourceTaskId: 'src', targetListId: 'ios-board', title: 'half', actorId: AGENT })
    if (!result.ok) throw new Error('handoff refused')

    Object.assign(db.tasks.get('src'), { assigneeId: 'u-jon', assigneeIds: ['u-jon'] })
    db.tasks.get(result.half.id).completed = true
    await promoteUnblockedDependents({ blockingTaskId: result.half.id, blockerCompleted: true })

    expect(db.tasks.get('src')).toMatchObject({ statusRole: 'ready', assigneeId: 'u-jon', handoffReturnAssigneeId: null })
  })

  it('refuses a finished source with HANDOFF_SOURCE_DONE and writes nothing', async () => {
    seedTask('src', { completed: true, assigneeId: AGENT })
    const { handoffTask } = await import('@/services/task-handoff.service')

    const result = await handoffTask({ sourceTaskId: 'src', targetListId: 'ios-board', title: 'half', actorId: AGENT })

    expect(result).toMatchObject({ ok: false, status: 409, code: 'HANDOFF_SOURCE_DONE' })
    if (!result.ok) expect(result.error).toBe('A finished task cannot be handed off. Reopen it first.')
    expect(createTaskWithSideEffects).not.toHaveBeenCalled()
    expect(db.edges).toEqual([])
  })

  it('a target list the caller may not add to refuses the create, and the source is untouched', async () => {
    seedTask('src', { statusRole: 'doing', assigneeId: AGENT })
    createTaskWithSideEffects.mockResolvedValueOnce({ ok: false, status: 403, error: "You don't have permission to create tasks in this list" })
    const { handoffTask } = await import('@/services/task-handoff.service')

    const result = await handoffTask({ sourceTaskId: 'src', targetListId: 'someone-elses', title: 'half', actorId: AGENT })

    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(db.edges).toEqual([])
    expect(db.tasks.get('src')).toMatchObject({ statusRole: 'doing', assigneeId: AGENT, handoffReturnAssigneeId: null })
  })

  it('a plain blocker still unassigns and remembers nobody (R2 unchanged outside a handoff)', async () => {
    seedTask('src', { statusRole: 'ready', assigneeId: AGENT, assigneeIds: [AGENT] })
    seedTask('other', {})
    const { addBlocker, promoteUnblockedDependents } = await import('@/services/task-dependency.service')

    await addBlocker({ taskId: 'src', blockingTaskId: 'other', userId: 'u-jon' })
    expect(db.tasks.get('src')).toMatchObject({ statusRole: 'waiting', assigneeId: null, handoffReturnAssigneeId: null })

    db.tasks.get('other').completed = true
    await promoteUnblockedDependents({ blockingTaskId: 'other', blockerCompleted: true })
    expect(db.tasks.get('src')).toMatchObject({ statusRole: 'ready', assigneeId: null })
  })
})

describe('AWTD-1695: the handoff wakes the agent it is for', () => {
  it('AWTD-1695: the half is created naming the handing-off agent as the wake actor', async () => {
    seedTask('src', { statusRole: 'doing', assigneeId: AGENT, assigneeIds: [AGENT] })
    const { handoffTask } = await import('@/services/task-handoff.service')
    await handoffTask({ sourceTaskId: 'src', targetListId: 'ios-board', title: 'half', actorId: 'u-jon', authorId: AGENT, actorType: 'agent' })
    expect(createTaskWithSideEffects).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'u-jon', wakeActor: { id: AGENT, type: 'agent' } }),
    )
  })

  it('AWTD-1695: the half completing wakes the holder the source returns to, as unblocked', async () => {
    seedTask('src', { statusRole: 'doing', assigneeId: AGENT, assigneeIds: [AGENT] })
    const { handoffTask } = await import('@/services/task-handoff.service')
    const { promoteUnblockedDependents } = await import('@/services/task-dependency.service')
    const result = await handoffTask({ sourceTaskId: 'src', targetListId: 'ios-board', title: 'half', actorId: AGENT, actorType: 'agent' })
    if (!result.ok) throw new Error('handoff refused')
    // Parking the source in Waiting is not an entry to Ready; nothing to wake for it.
    wakeAgentsForTaskWrite.mockClear()

    db.tasks.get(result.half.id).completed = true
    await promoteUnblockedDependents({ blockingTaskId: result.half.id, actorId: 'ai-agent-copilot', actorType: 'agent', blockerCompleted: true })

    expect(wakeAgentsForTaskWrite).toHaveBeenCalledWith({
      before: { id: 'src', statusRole: 'waiting' },
      after: { id: 'src', statusRole: 'ready' },
      actor: { id: 'ai-agent-copilot', type: 'agent' },
      reason: 'unblocked',
    })
  })
})

describe('ADEV-557 handoff stamp: the server says who asked', () => {
  it('stamps the half with a system comment and exposes requestedFrom from the blocker row', async () => {
    seedTask('src', { identifier: 'WIN-9', title: 'Need screenshots', statusRole: 'doing', assigneeId: AGENT, assigneeIds: [AGENT], lists: [{ id: 'win-board', name: 'Windows' }] })
    const { handoffTask } = await import('@/services/task-handoff.service')
    const { loadRequestedFrom } = await import('@/lib/handoff-origin')

    const result = await handoffTask({ sourceTaskId: 'src', targetListId: 'mac-board', title: 'Screenshots', actorId: AGENT, actorType: 'agent' })
    if (!result.ok) throw new Error('handoff refused')

    expect(db.comments).toEqual([
      expect.objectContaining({ taskId: result.half.id, authorId: null, systemEventType: 'HANDOFF_REQUEST' }),
    ])
    expect(db.comments[0].content).toBe('Handoff requested from WIN-9 "Need screenshots" on Windows, signed by Claude Agent.')

    const stamp = (await loadRequestedFrom([result.half.id], 'u-jon')).get(result.half.id)
    expect(stamp).toEqual({
      taskId: 'src',
      identifier: 'WIN-9',
      title: 'Need screenshots',
      listId: 'win-board',
      listName: 'Windows',
      by: { id: AGENT, name: 'Claude Agent', isAIAgent: true },
    })
  })

  it('ADEV-658: a caller who cannot read the source board gets who asked, not its title or board name', async () => {
    seedTask('src', { identifier: 'WIN-9', title: 'Private plans', statusRole: 'doing', assigneeId: AGENT, assigneeIds: [AGENT], lists: [{ id: 'private-board', name: 'Secret board' }] })
    const { handoffTask } = await import('@/services/task-handoff.service')
    const { loadRequestedFrom } = await import('@/lib/handoff-origin')
    const result = await handoffTask({ sourceTaskId: 'src', targetListId: 'mac-board', title: 'Half', actorId: AGENT, actorType: 'agent' })
    if (!result.ok) throw new Error('handoff refused')

    const outsider = (await loadRequestedFrom([result.half.id], 'u-board-b-only')).get(result.half.id)
    expect(outsider).toEqual({
      taskId: null,
      identifier: null,
      title: null,
      listId: null,
      listName: null,
      by: { id: AGENT, name: 'Claude Agent', isAIAgent: true },
    })

    db.visibleLists.add('private-board')
    const member = (await loadRequestedFrom([result.half.id], 'u-both')).get(result.half.id)
    expect(member).toMatchObject({ taskId: 'src', title: 'Private plans', listName: 'Secret board' })
  })

  it('a description that fakes the stamp wording produces no requestedFrom', async () => {
    seedTask('faked', { description: 'Handoff requested from WIN-9 "x" on Windows, signed by Claude Agent.' })
    const { loadRequestedFrom } = await import('@/lib/handoff-origin')
    expect((await loadRequestedFrom(['faked'], 'u-jon')).size).toBe(0)
  })

  it('a plain create has none, even with a human comment copying the wording and a cross-board blocker', async () => {
    seedTask('src2', { lists: [{ id: 'win-board', name: 'Windows' }] })
    seedTask('plain')
    db.edges.push({ blockedTaskId: 'src2', blockingTaskId: 'plain', createdAt: new Date(), createdById: AGENT })
    db.comments.push({ taskId: 'plain', authorId: 'u-jon', systemEventType: null, content: 'Handoff requested from WIN-9' })
    const { loadRequestedFrom } = await import('@/lib/handoff-origin')
    expect((await loadRequestedFrom(['plain'], 'u-jon')).size).toBe(0)
  })
})

describe('ADEV-1635 the stamp is read by everybody on the half, not only who asked', () => {
  const handOff = async (sourceSeats: string[]) => {
    seedTask('src', {
      identifier: 'WIN-9',
      title: 'Secret plans',
      statusRole: 'doing',
      assigneeId: AGENT,
      assigneeIds: [AGENT],
      lists: [{ id: 'private-board', name: 'Hidden board', ownerId: 'u-jon', listMembers: sourceSeats.map(userId => ({ userId, role: 'member' })) }],
    })
    const { handoffTask } = await import('@/services/task-handoff.service')
    const result = await handoffTask({ sourceTaskId: 'src', targetListId: 'mac-board', title: 'Half', actorId: AGENT, actorType: 'agent' })
    if (!result.ok) throw new Error('handoff refused')
    expect(db.comments).toHaveLength(1)
    return { halfId: result.half.id as string, content: db.comments[0].content as string }
  }

  const expectNothingOfTheSource = (content: string) => {
    for (const secret of ['Secret plans', 'WIN-9', 'Hidden board']) expect(content).not.toContain(secret)
    expect(content).toBe('Handoff requested from another board, signed by Claude Agent.')
  }

  it('somebody on the half cannot open the source: it is not named, and requestedFrom still works', async () => {
    db.halfLists = [{ id: 'mac-board', privacy: 'PRIVATE', ownerId: 'u-jon', listMembers: [{ userId: 'u-seat', role: 'member' }] }]
    const { halfId, content } = await handOff([])
    expectNothingOfTheSource(content)

    db.visibleLists.add('private-board')
    const { loadRequestedFrom } = await import('@/lib/handoff-origin')
    expect((await loadRequestedFrom([halfId], 'u-jon')).get(halfId)).toMatchObject({ taskId: 'src', title: 'Secret plans' })
  })

  it('a half on a public list has readers who are not on it: the source is not named', async () => {
    db.halfLists = [{ id: 'mac-board', privacy: 'PUBLIC', ownerId: 'u-jon' }]
    expectNothingOfTheSource((await handOff([])).content)
  })

  it('everybody on the half can open the source: it is named', async () => {
    db.halfLists = [{ id: 'mac-board', privacy: 'PRIVATE', ownerId: 'u-jon', listMembers: [{ userId: 'u-seat', role: 'member' }] }]
    expect((await handOff(['u-seat'])).content).toBe(
      'Handoff requested from WIN-9 "Secret plans" on Hidden board, signed by Claude Agent.',
    )
  })
})

describe('ADEV-941 handoff keeps the client', () => {
  it("forwards the whole analytics client to the half's create", async () => {
    seedTask('src', { statusRole: 'doing', assigneeId: AGENT, assigneeIds: [AGENT] })
    const { handoffTask } = await import('@/services/task-handoff.service')
    const analyticsClient = { platform: 'iOS-app', appVersion: '263', unknownUserAgent: null }

    await handoffTask({ sourceTaskId: 'src', targetListId: 'ios-board', title: 'half', actorId: AGENT, analyticsClient } as never)

    expect(createTaskWithSideEffects).toHaveBeenCalledWith(expect.objectContaining({ analyticsClient }))
  })
})
