/**
 * ADEV-422: an agent with no connection cannot be given tasks on ANY path that
 * sets an assignee. ADEV-414 only guarded PATCH /api/v1/tasks/[id]; create
 * (v1 and legacy), copy and handoff all reach `authorizeNewTaskAssignee`, and
 * every update reaches `authorizeAssigneeWrite`, so the gate lives there.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const userFindUnique = vi.hoisted(() => vi.fn())
const findNotConnected = vi.hoisted(() => vi.fn())

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findUnique: userFindUnique, count: vi.fn(async () => 0) },
    taskList: { findMany: vi.fn(async () => []), count: vi.fn(async () => 1) },
  },
}))
vi.mock('@/lib/ai/assignable-agents', () => ({ findNotConnectedAgentAssignees: findNotConnected }))
vi.mock('@/lib/backends/resolve', () => ({
  taskBackendFor: vi.fn(async () => ({ kind: 'astrid' })),
  GITHUB_PROJECT_BACKEND: 'github-project',
}))

import { AgentConnectionUnknownError } from '@/lib/ai/agent-connection-unknown'
import { authorizeAssigneeWrite, authorizeNewTaskAssignee } from '@/services/assignee-authorization'

const ACTOR = 'actor'
const AGENT = 'ai-agent-gemini'
const GEMINI = { id: AGENT, name: 'Gemini', email: 'gemini@example.test' }

describe('not-connected agents are refused on every assignee path (ADEV-422)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    userFindUnique.mockResolvedValue({ isAIAgent: true })
    findNotConnected.mockImplementation(async (_userId: string, ids: string[]) =>
      ids.includes(AGENT) ? [GEMINI] : [])
  })

  it('create, copy and handoff: refuses with AGENT_NOT_CONNECTED (422)', async () => {
    const result = await authorizeNewTaskAssignee({
      requested: AGENT,
      resolved: AGENT,
      actorId: ACTOR,
      targetListIds: [],
      requireListMembership: true,
    })
    expect(result).toMatchObject({
      ok: false,
      status: 422,
      code: 'AGENT_NOT_CONNECTED',
      error: 'Gemini is not connected, so it cannot be given tasks. Connect it in Settings first.',
    })
  })

  it('create: a connected agent is still accepted', async () => {
    findNotConnected.mockResolvedValue([])
    const result = await authorizeNewTaskAssignee({
      requested: AGENT,
      resolved: AGENT,
      actorId: ACTOR,
      targetListIds: [],
      requireListMembership: false,
    })
    expect(result.ok).toBe(true)
  })

  it('update: refuses a newly added not-connected agent', async () => {
    const result = await authorizeAssigneeWrite({
      intent: { assigneeId: AGENT },
      actorId: ACTOR,
      task: { id: 't1', creatorId: ACTOR, assigneeId: null },
      targetListIds: [],
      requireListMembership: false,
    })
    expect(result).toMatchObject({ ok: false, status: 422, code: 'AGENT_NOT_CONNECTED' })
    expect(findNotConnected).toHaveBeenCalledWith(ACTOR, [AGENT])
  })

  it('ADEV-1478: "could not check" is a temporary 503 that says to try again, on create and update', async () => {
    findNotConnected.mockRejectedValue(new AgentConnectionUnknownError(GEMINI))
    const refused = { ok: false, status: 503, code: 'AGENT_CONNECTION_UNKNOWN', error: expect.stringContaining('Try again') }
    expect(await authorizeNewTaskAssignee({
      requested: AGENT, resolved: AGENT, actorId: ACTOR, targetListIds: [], requireListMembership: false,
    })).toMatchObject(refused)
    expect(await authorizeAssigneeWrite({
      intent: { assigneeId: AGENT },
      actorId: ACTOR,
      task: { id: 't1', creatorId: ACTOR, assigneeId: null },
      targetListIds: [],
      requireListMembership: false,
    })).toMatchObject(refused)
  })

  it('ADEV-1478: an agent signing for a person is judged on the person\'s connections, itself included', async () => {
    for (const actorId of ['ai-agent-copilot', AGENT]) {
      findNotConnected.mockClear()
      await authorizeAssigneeWrite({
        intent: { assigneeId: AGENT },
        actorId,
        connectionUserId: 'person',
        task: { id: 't1', creatorId: actorId, assigneeId: null },
        targetListIds: [],
        requireListMembership: false,
      })
      expect(findNotConnected).toHaveBeenCalledWith('person', [AGENT])
    }
  })

  it('update: an agent the task already has never blocks other edits', async () => {
    const result = await authorizeAssigneeWrite({
      intent: { assigneeId: AGENT },
      actorId: ACTOR,
      task: { id: 't1', creatorId: ACTOR, assigneeId: AGENT },
      targetListIds: [],
      requireListMembership: false,
    })
    expect(findNotConnected).toHaveBeenCalledWith(ACTOR, [])
    expect(result.ok).toBe(true)
  })
})
