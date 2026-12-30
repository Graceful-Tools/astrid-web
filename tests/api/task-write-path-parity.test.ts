/**
 * Contract test for task fb94f2ee — the acceptance criterion.
 *
 * The same completion scenario is driven through all three task-write
 * surfaces (v1 PUT, agent PATCH, MCP; the legacy PUT was deleted in AWTD-839) and the resulting DB state and
 * side effects must be identical. Five independent implementations of "update
 * a task" had drifted: v1 never rescheduled reminders, never cancelled an
 * in-flight coding workflow and never synced manual-sort memberships; the
 * agent PATCH was a raw prisma.task.update with no completion stamping, no
 * statusRole clearing (violating the schema invariant), no repeating
 * roll-forward and no events at all — so an agent completing a repeating task
 * killed the series.
 *
 * Whatever the surfaces do, they must now do it the same way.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
// AWTD-1462: reminders, notifications, stats and dependents run after the
// response (a task-updated job); held here and flushed before asserting.
vi.mock('@/lib/background', async () => (await import('../utils/after-response')).backgroundMock)
import { flushAfterResponse, discardAfterResponse } from '../utils/after-response'
beforeEach(() => discardAfterResponse())

const taskFindUnique = vi.hoisted(() => vi.fn())
const taskFindFirst = vi.hoisted(() => vi.fn())
const taskUpdate = vi.hoisted(() => vi.fn())
const cancelActiveCodingWorkflow = vi.hoisted(() => vi.fn())
const rescheduleRemindersForUpdate = vi.hoisted(() => vi.fn())
const handleRepeatingTaskCompletion = vi.hoisted(() => vi.fn())
const applyRepeatingTaskRollForward = vi.hoisted(() => vi.fn())
const recordTaskEvents = vi.hoisted(() => vi.fn())
const notifyTaskUpdate = vi.hoisted(() => vi.fn())
const dispatchAgentAssignment = vi.hoisted(() => vi.fn())
const wakeAgentsForTaskWrite = vi.hoisted(() => vi.fn(async () => undefined))
// The TaskBackend seam (spec §5.2 step 8). Defaults to the local passthrough;
// cases below swap in a fake remote that reshapes or refuses.
const fakeBackend = vi.hoisted(() => ({
  kind: 'github_project' as const,
  createTask: vi.fn(async (_ctx: unknown, data: Record<string, unknown>) => ({ ok: true as const, value: data })),
  updateTask: vi.fn(async (_ctx: unknown, _id: string, data: Record<string, unknown>) => ({ ok: true as const, value: data })),
  deleteTask: vi.fn(async () => ({ ok: true as const, value: undefined })),
}))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    task: { findUnique: taskFindUnique, findFirst: taskFindFirst, update: taskUpdate },
    taskList: { findMany: vi.fn(async () => []) },
    comment: { create: vi.fn() },
    user: { findUnique: vi.fn(async () => ({ isAIAgent: false })) },
    codingTaskWorkflow: { findUnique: vi.fn(), update: vi.fn() },
  },
}))
vi.mock('@/lib/tasks/cancel-active-coding-workflow', () => ({ cancelActiveCodingWorkflow }))
vi.mock('@/lib/reminder-scheduling', () => ({ rescheduleRemindersForUpdate }))
// The real task-update-handler runs, so the closed-reason rule is exercised
// rather than asserted against a mock. Only the leaf handlers are stubbed.
vi.mock('@/lib/repeating-task-handler', () => ({
  handleRepeatingTaskCompletion,
  applyRepeatingTaskRollForward,
}))
vi.mock('@/lib/task-state-change-tracker', () => ({
  detectTaskStateChanges: vi.fn(() => []),
  formatStateChangesAsComment: vi.fn(() => ''),
}))
// Stubbed to "no events" for every case but the AWTD-1329 one, which runs the
// real diff to see what the update path hands each consumer.
const diffTaskEvents = vi.hoisted(() => vi.fn((..._args: unknown[]): unknown[] => []))
vi.mock('@/lib/task-events', () => ({ diffTaskEvents, recordTaskEvents }))
vi.mock('@/lib/notification-store', () => ({ notifyTaskUpdate }))
vi.mock('@/services/agent-assignment-dispatch', () => ({ dispatchAgentAssignment }))
vi.mock('@/lib/agent-wake', () => ({ wakeAgentsForTaskWrite }))
vi.mock('@/lib/backends/resolve', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/backends/resolve')>()),
  taskBackendFor: async () => fakeBackend,
}))
const authorizeAssigneeWrite = vi.hoisted(() => vi.fn())
vi.mock('@/services/assignee-authorization', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/assignee-authorization')>()
  authorizeAssigneeWrite.mockImplementation(actual.authorizeAssigneeWrite)
  return { ...actual, authorizeAssigneeWrite }
})

// Everything else the handlers fire off afterwards wants a real DB/Redis/SSE.
vi.mock('@/lib/sse-utils', () => ({ broadcastToUsers: vi.fn() }))
vi.mock('@/lib/redis', () => ({ RedisCache: { del: vi.fn(), keys: { userTasks: (id: string) => id } }, isRedisAvailable: vi.fn(async () => false) }))
vi.mock('@/lib/analytics-events', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The shared update verb records the analytics event itself now.
  trackAnalyticsEvent: vi.fn(),
 trackEventFromRequest: vi.fn(), AnalyticsEventType: {} }))
vi.mock('@/lib/list-member-utils', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  hasListAccess: vi.fn(() => true),
  getListMemberIds: vi.fn(() => []),
}))
vi.mock('@/lib/sync/mirror-deletes', () => ({ mirrorExternalDeletesForTask: vi.fn() }))
vi.mock('@/lib/agent-protocol', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  enrichTaskForAgent: vi.fn((t: unknown) => t),
}))
vi.mock('@/lib/deletion-log', () => ({ audienceForTask: vi.fn(async () => []), recordDeletion: vi.fn() }))
vi.mock('@/lib/user-stats', () => ({ invalidateUserStats: vi.fn() }))
vi.mock('@/lib/task-identifier', () => ({ resolveTaskIdOrIdentifier: vi.fn(async (id: string) => id) }))
vi.mock('@/lib/tasks/sync-manual-sort-memberships', () => ({ syncManualSortMemberships: vi.fn() }))
vi.mock('@/lib/placeholder-user-service', () => ({ placeholderUserService: { resolvePlaceholder: vi.fn() } }))
vi.mock('@/lib/list-permissions', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canUserEditTask: vi.fn(() => true),
}))

// The MCP operations surface authenticates differently from the HTTP ones — a
// token rather than a session — so its validator is stubbed to a resolved
// actor. Everything past that point is the behaviour under test.
vi.mock('@/app/api/mcp/operations/handlers/shared', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveMCPActor: vi.fn(async () => ({
    userId: 'user-1',
    user: { id: 'user-1', name: 'Jon', email: 'jon@example.com' },
    token: { id: 'token-1' },
  })),
  getListMemberIdsByListId: vi.fn(async () => []),
}))
vi.mock('@/lib/session-utils', () => ({ getUnifiedSession: vi.fn(async () => ({ user: { id: 'user-1', email: 'jon@example.com', name: 'Jon' } })) }))
vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: vi.fn(async () => ({
      userId: 'user-1', source: 'oauth', scopes: ['tasks:write'], isAIAgent: false,
      user: { id: 'user-1', email: 'jon@example.com', name: 'Jon', isAIAgent: false },
    })),
    requireScopes: vi.fn(),
    requireTaskAccess: vi.fn(),
    requireTaskReadAccess: vi.fn(),
    // The query answers from a stub here; who it matches is proven on real rows
    // in mcp-task-write-access-adev-1405.test.ts.
    taskWriteAccessWhere: vi.fn(() => ({})),
    getDeprecationWarning: vi.fn(() => null),
    UnauthorizedError, ForbiddenError,
  }
})
vi.mock('@/lib/api-agent-auth-wrapper', () => ({
  withAgentAuth: (_opts: unknown, handler: (...a: unknown[]) => unknown) =>
    (req: unknown, ctx: unknown) =>
      handler(req, { userId: 'user-1', clientId: 'agent-1', scopes: ['tasks:read', 'tasks:write'] }, ctx),
}))
vi.mock('@/lib/agent-rate-limiter', () => ({
  checkAgentRateLimit: vi.fn(async () => ({ response: null, headers: {} })),
  addRateLimitHeaders: (res: unknown) => res,
  AGENT_RATE_LIMITS: { TASKS: {} },
}))

const OPEN_TASK = {
  id: 'task-1',
  title: 'A task',
  description: '',
  completed: false,
  completedAt: null,
  completedSource: null,
  closedReason: null,
  statusRole: 'doing',
  priority: 0,
  assigneeId: 'user-1',
  creatorId: 'user-1',
  dueDateTime: new Date('2026-09-10T10:00:00.000Z'),
  isAllDay: false,
  updatedAt: new Date('2026-09-01T00:00:00.000Z'),
  repeating: 'never',
  repeatingData: null,
  repeatFrom: 'COMPLETION_DATE',
  occurrenceCount: 0,
  lists: [],
  assignee: null,
  comments: [],
}

function ctx() {
  return { params: Promise.resolve({ id: 'task-1' }) } as never
}

function jsonReq(url: string, method: string, body: unknown) {
  return new NextRequest(url, {
    method,
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
  }) as never
}

/** Drive `{ completed: true }` through one surface and return the prisma update data. */
const SURFACES = {
  async v1(body: unknown) {
    const { PUT } = await import('@/app/api/v1/tasks/[id]/route')
    return await PUT(jsonReq('http://localhost/api/v1/tasks/task-1', 'PUT', body), ctx())
  },
  async agent(body: unknown) {
    const { PATCH } = await import('@/app/api/v1/agent/tasks/[id]/route')
    return await PATCH(jsonReq('http://localhost/api/v1/agent/tasks/task-1', 'PATCH', body), ctx())
  },
  // Both MCP surfaces were raw prisma.task.update calls: no completion stamp,
  // no statusRole clearing (breaking the schema invariant), no repeating
  // roll-forward — so an agent completing a repeating task over MCP killed the
  // series, exactly the bug fb94f2ee fixed for the agent PATCH (epic 9dedd8aa).
  async mcpOperations(body: unknown) {
    const { updateTask } = await import('@/app/api/mcp/operations/handlers/task-operations')
    return await updateTask('token', 'task-1', body as never, 'user-1')
  },
}

// The legacy PUT /api/tasks/[id] was a fourth surface until the census cleared
// it for deletion (AWTD-839).
const NAMES = ['v1', 'agent', 'mcpOperations'] as const

function updateData() {
  return taskUpdate.mock.calls.at(-1)?.[0]?.data ?? {}
}

beforeEach(() => {
  vi.clearAllMocks()
  taskFindUnique.mockResolvedValue({ ...OPEN_TASK })
  taskFindFirst.mockResolvedValue({ ...OPEN_TASK })
  taskUpdate.mockResolvedValue({ ...OPEN_TASK, completed: true })
  handleRepeatingTaskCompletion.mockResolvedValue(null)
  cancelActiveCodingWorkflow.mockResolvedValue({ cancelled: false })
  fakeBackend.updateTask.mockImplementation(async (_ctx, _id, data) => ({ ok: true as const, value: data }))
})

describe.each(NAMES)('%s task-write surface — completion semantics (task fb94f2ee)', (name) => {
  const drive = SURFACES[name]

  it('stamps completedAt and completedSource', async () => {
    await drive({ completed: true })
    const data = updateData()
    expect(data.completedAt).toBeInstanceOf(Date)
    expect(data.completedSource).toBe('astrid')
  })

  it('clears statusRole — a done task carries no board status', async () => {
    await drive({ completed: true })
    expect(updateData().statusRole).toBeNull()
  })

  it('cancels an in-flight coding workflow', async () => {
    await drive({ completed: true })
    expect(cancelActiveCodingWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task-1' })
    )
  })

  it('reschedules reminders', async () => {
    await drive({ completed: true })
    await flushAfterResponse()
    expect(rescheduleRemindersForUpdate).toHaveBeenCalled()
  })

  it('records task events and notifies', async () => {
    await drive({ completed: true })
    await flushAfterResponse()
    expect(recordTaskEvents).toHaveBeenCalled()
    expect(notifyTaskUpdate).toHaveBeenCalled()
  })

  it('rolls a repeating series forward on an ordinary completion', async () => {
    handleRepeatingTaskCompletion.mockResolvedValue({
      shouldRollForward: true, shouldTerminate: false,
      nextDueDate: new Date('2026-09-17T10:00:00.000Z'), newOccurrenceCount: 1,
    })

    await drive({ completed: true })

    expect(applyRepeatingTaskRollForward).toHaveBeenCalledWith('task-1', expect.anything(), undefined)
  })

  // AWTD-1092: the last occurrence of a series (count or until reached) used to
  // stay OPEN. The terminate branch cleared the recurrence but never completed
  // the task, and the surface returned early as if it had rolled forward — so
  // the user had to complete it a second time. The parity cases above only
  // ever mocked shouldTerminate: false.
  it('completes the final occurrence when the series terminates', async () => {
    handleRepeatingTaskCompletion.mockResolvedValue({
      shouldRollForward: false, shouldTerminate: true,
      nextDueDate: null, newOccurrenceCount: 3,
    })

    await drive({ completed: true })

    expect(applyRepeatingTaskRollForward).toHaveBeenCalledWith('task-1', expect.objectContaining({ shouldTerminate: true }), undefined)
    const data = updateData()
    expect(data.completed).toBe(true)
    expect(data.completedAt).toBeInstanceOf(Date)
    expect(data.statusRole).toBeNull()
  })

  it('does NOT roll a repeating series forward when the occurrence is CANCELED', async () => {
    // "we're not doing this one" and "this one is done, schedule the next" are
    // opposite intents (task 11042ae3). v1 skipped this guard entirely.
    handleRepeatingTaskCompletion.mockResolvedValue({
      shouldRollForward: true, shouldTerminate: false,
      nextDueDate: new Date('2026-09-17T10:00:00.000Z'), newOccurrenceCount: 1,
    })

    await drive({ completed: true, closedReason: 'canceled' })

    expect(applyRepeatingTaskRollForward).not.toHaveBeenCalled()
  })

  // P1 step 3: the update path dispatches through the same helper as create.
  // It used to depend on a $extends hook in lib/prisma.ts instead.
  it('dispatches an assignee change through the one agent-assignment helper', async () => {
    taskUpdate.mockResolvedValue({ ...OPEN_TASK, assigneeId: 'agent-1', assignee: { id: 'agent-1', isAIAgent: true } })
    // Who may be assigned is the assignee rule's business, tested on its own;
    // this case is about what happens once the assignment is allowed.
    authorizeAssigneeWrite.mockResolvedValueOnce({ ok: true, assigneeIds: ['agent-1'] })

    await drive({ assigneeId: 'agent-1' })

    expect(dispatchAgentAssignment).toHaveBeenCalledTimes(1)
    expect(dispatchAgentAssignment).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'task-1', assigneeId: 'agent-1', previousAssigneeId: 'user-1', deferred: true }),
    )
  })

  it('does not dispatch when the assignee is unchanged', async () => {
    await drive({ completed: true })

    expect(dispatchAgentAssignment).not.toHaveBeenCalled()
  })

  // ── The TaskBackend seam (spec §5.2 step 8) ──────────────────────────────
  it('asks the owning backend AFTER the service rules, with the computed row', async () => {
    await drive({ completed: true })

    expect(fakeBackend.updateTask).toHaveBeenCalledWith(
      { actorId: 'user-1' },
      'task-1',
      expect.objectContaining({ completed: true, completedAt: expect.any(Date), statusRole: null }),
    )
  })

  it('writes what the backend accepted, not what it was asked', async () => {
    fakeBackend.updateTask.mockImplementation(async (_ctx, _id, data) => ({
      ok: true as const, value: { ...data, title: 'Normalised by the remote' },
    }))

    await drive({ completed: true })

    expect(updateData().title).toBe('Normalised by the remote')
  })

  it('writes nothing and fires no side effects when the backend refuses', async () => {
    fakeBackend.updateTask.mockResolvedValue({ ok: false, status: 403, error: 'Remote refused' } as never)

    // The MCP surface reports a refusal by throwing; the HTTP ones by status.
    await drive({ completed: true }).catch(() => undefined)

    expect(taskUpdate).not.toHaveBeenCalled()
    expect(recordTaskEvents).not.toHaveBeenCalled()
    expect(notifyTaskUpdate).not.toHaveBeenCalled()
  })

  it('clears the completion stamp when the task is reopened', async () => {
    taskFindUnique.mockResolvedValue({ ...OPEN_TASK, completed: true, completedAt: new Date(), completedSource: 'astrid' })
    taskFindFirst.mockResolvedValue({ ...OPEN_TASK, completed: true, completedAt: new Date(), completedSource: 'astrid' })

    await drive({ completed: false })

    const data = updateData()
    expect(data.completedAt).toBeNull()
    expect(data.completedSource).toBeNull()
  })
})

// ADEV-1543: update_task promises that closedReason "sets completed", but the reason was stored on
// a task that stayed open in Ready, where another agent could pick it up.
describe.each(NAMES)('%s task-write surface: closedReason alone closes the task (ADEV-1543)', (name) => {
  const drive = SURFACES[name]
  const given = (task: Record<string, unknown>) => {
    taskFindUnique.mockResolvedValue({ ...OPEN_TASK, ...task })
    taskFindFirst.mockResolvedValue({ ...OPEN_TASK, ...task })
  }

  it.each(['canceled', 'duplicate', 'not_planned'])('%s completes the task and takes it off the agent queue', async (reason) => {
    given({ statusRole: 'ready' })

    await drive({ closedReason: reason })

    // The queue is open tasks in Ready: both halves have to go.
    expect(updateData()).toMatchObject({
      completed: true, completedAt: expect.any(Date), completedSource: 'astrid', closedReason: reason, statusRole: null,
    })
    expect(cancelActiveCodingWorkflow).toHaveBeenCalled()
  })

  it('does not roll a repeating series forward', async () => {
    given({ repeating: 'weekly' })
    handleRepeatingTaskCompletion.mockResolvedValue({
      shouldRollForward: true, shouldTerminate: false,
      nextDueDate: new Date('2026-09-17T10:00:00.000Z'), newOccurrenceCount: 1,
    })

    await drive({ closedReason: 'canceled' })

    expect(applyRepeatingTaskRollForward).not.toHaveBeenCalled()
    expect(updateData().completed).toBe(true)
  })

  it.each([false, true])('null clears the reason and leaves completed: %s alone', async (completed) => {
    given({ completed, closedReason: 'duplicate' })

    await drive({ closedReason: null })

    expect(updateData().closedReason).toBeNull()
    expect(updateData()).not.toHaveProperty('completed')
    expect(updateData()).not.toHaveProperty('completedAt')
  })

  // The GitHub issue sync sends exactly this when only the reason changed.
  it('changes the reason on a done task without restamping when it was completed', async () => {
    given({ completed: true, completedAt: new Date('2026-09-02T00:00:00.000Z'), statusRole: null })

    await drive({ closedReason: 'duplicate' })

    expect(updateData().closedReason).toBe('duplicate')
    expect(updateData()).not.toHaveProperty('completedAt')
  })

  it('an explicit completed: false wins, and the reason is dropped', async () => {
    await drive({ completed: false, closedReason: 'canceled' })

    expect(updateData()).toMatchObject({ completed: false, closedReason: null })
  })
})

describe('every task-write surface goes through the service (epic 9dedd8aa)', () => {
  it.each([
    'app/api/v1/tasks/[id]/route.ts',
    'app/api/v1/agent/tasks/[id]/route.ts',
    'app/api/mcp/operations/handlers/task-operations.ts',
    // mcp/handlers/tasks.ts mixes ESM imports with require() for its schema and
    // token modules, so vitest cannot load it and it cannot be driven above.
    // Covered structurally instead — the same way the DELETE and CREATE slices
    // cover this one file, and for the same reason.
    'mcp/handlers/tasks.ts',
  ])('%s does not hand-roll the update', async (file) => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const src = readFileSync(join(process.cwd(), file), 'utf8')

    // One implementation per verb: no surface calls prisma.task.update itself.
    expect(src).not.toMatch(/prisma\.task\.update\(/)
    expect(src).toMatch(/updateTaskWithSideEffects/)
  })
})

// AWTD-1329: a board move is recorded (list insights times each lane from it)
// but is not news — notifying on it would ping a creator whenever anyone, or
// any agent, drags or claims the card.
describe.each(NAMES)('%s task-write surface — a lane move is history, not news (AWTD-1329)', (name) => {
  it('records status_changed and keeps it out of notifications', async () => {
    const actual = await vi.importActual<typeof import('@/lib/task-events')>('@/lib/task-events')
    diffTaskEvents.mockImplementation(actual.diffTaskEvents as never)
    taskFindUnique.mockResolvedValue({ ...OPEN_TASK, statusRole: 'ready' })
    taskFindFirst.mockResolvedValue({ ...OPEN_TASK, statusRole: 'ready' })
    taskUpdate.mockResolvedValue({ ...OPEN_TASK, statusRole: 'doing' })

    await SURFACES[name]({ statusRole: 'doing' })

    const recorded = recordTaskEvents.mock.calls.at(-1)?.[0]?.events ?? []
    expect(recorded).toContainEqual({ kind: 'status_changed', from: 'ready', to: 'doing' })
    const notified = notifyTaskUpdate.mock.calls.at(-1)?.[0]?.events ?? []
    expect(notified.map((e: { kind: string }) => e.kind)).not.toContain('status_changed')

    diffTaskEvents.mockImplementation(() => [])
  })
})

describe.each(NAMES)('%s task-write surface — opt-in agent wake (AWTD-1556)', (name) => {
  it('AWTD-1556: hands the before and after of a Ready move to the one wake hook', async () => {
    taskFindUnique.mockResolvedValue({ ...OPEN_TASK, statusRole: null })
    taskFindFirst.mockResolvedValue({ ...OPEN_TASK, statusRole: null })
    taskUpdate.mockResolvedValue({ ...OPEN_TASK, statusRole: 'ready' })

    const res = await SURFACES[name]({ statusRole: 'ready' })

    expect(wakeAgentsForTaskWrite).toHaveBeenCalledTimes(1)
    expect(wakeAgentsForTaskWrite).toHaveBeenCalledWith({
      before: expect.objectContaining({ id: 'task-1', statusRole: null }),
      after: expect.objectContaining({ id: 'task-1', statusRole: 'ready' }),
      // Who wrote it: an agent's own write never wakes itself (AWTD-1695).
      actor: expect.objectContaining({ type: expect.stringMatching(/^(user|agent)$/) }),
    })
    // The write itself is untouched: the hook never throws and queues at most a job.
    if (res && typeof res === 'object' && 'status' in res) expect((res as Response).status).toBeLessThan(400)
  })
})
