/**
 * ADEV-1476: whether an agent is offered, and whether it can be given work, is one decision. Each
 * row of the table goes through the shared model, the search route and the server's own assignment
 * check, over one roster and astrid-core's real rules, so none of the three can answer differently.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { agentEmail, customAgentEmail } from '@/lib/brand/agent-emails'
import { matchesWhere } from '@/tests/helpers/prisma-where'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findMany: vi.fn(), findUnique: vi.fn(), count: vi.fn(async () => 0) },
    taskList: { findMany: vi.fn() },
    agentListPresence: { findMany: vi.fn(async () => []) },
  },
}))
vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: vi.fn(), requireScopes: vi.fn(),
    getDeprecationWarning: vi.fn(() => null), UnauthorizedError, ForbiddenError,
  }
})
vi.mock('@/lib/ai/agent-execution-mode', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/ai/agent-execution-mode')>()
  return { ...actual, getAgentExecutionModes: vi.fn(actual.getAgentExecutionModes) }
})
vi.mock('@/lib/ai/ensure-agent-user', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/ai/ensure-agent-user')>()),
  ensureOfferedAgentUsers: vi.fn(),
}))
vi.mock('@/lib/connections/list-connections', () => ({ listConnections: vi.fn() }))
vi.mock('@/lib/api-key-cache', () => ({ hasValidApiKey: vi.fn(async () => false) }))
vi.mock('@/lib/backends/resolve', () => ({
  taskBackendFor: vi.fn(async () => ({ kind: 'astrid' })),
  GITHUB_PROJECT_BACKEND: 'github-project',
}))

import { GET } from '@/app/api/v1/users/search/route'
import { getAgentExecutionModes } from '@/lib/ai/agent-execution-mode'
import { agentEligibility, loadAgentSettings, loadKnownAgents } from '@/lib/ai/assignable-agents'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { hasValidApiKey } from '@/lib/api-key-cache'
import { isAssignable, offerableUsers, type AssignableUser } from '@/lib/assignable-users'
import { listConnections } from '@/lib/connections/list-connections'
import { pickerAgents } from '@/lib/custom-agents/agent-picker'
import { prisma } from '@/lib/prisma'
import { authorizeAssigneeWrite, authorizeNewTaskAssignee } from '@/services/assignee-authorization'

const SHARED = 'shared-list'
const FILTER = 'saved-filter'

interface Row {
  id: string; name: string; email: string; image: null; mcpSettings: string | null
  isAIAgent: boolean; isActive: boolean; aiAgentType: string | null; aiAgentConfig: null
  agentOwnerId: string | null; agentKind: string | null; agentChosenName: null
  agentOwner: { id: string; name: string; email: string } | null
  ownedLists: Array<{ id: string }>; listMemberships: Array<{ listId: string }>; projectMemberships: object[]
}
const row = (id: string, over: Partial<Row> = {}): Row => ({
  id, name: id, email: `${id}@example.test`, image: null, mcpSettings: null,
  isAIAgent: false, isActive: true, aiAgentType: null, aiAgentConfig: null,
  agentOwnerId: null, agentKind: null, agentChosenName: null, agentOwner: null,
  ownedLists: [], listMemberships: [{ listId: SHARED }], projectMemberships: [], ...over,
})
const builtIn = (mailbox: string, over: Partial<Row> = {}) =>
  row(mailbox, { email: agentEmail(mailbox), isAIAgent: true, aiAgentType: 'coding_agent', ...over })
const personal = (id: string, owner: Row) => row(id, {
  email: customAgentEmail(id), isAIAgent: true, aiAgentType: 'openclaw_worker', agentKind: 'claude',
  agentOwnerId: owner.id, agentOwner: { id: owner.id, name: owner.name, email: owner.email },
})

/** Olive owns the list. Vic, a member of it, is looking and assigning. */
const olive = row('olive', { ownedLists: [{ id: SHARED }], listMemberships: [] })
let vic: Row
let roster: Row[]

const agentModes = (modes: Record<string, string>) => { vic.mcpSettings = JSON.stringify({ agentModes: modes }) }

function lists() {
  const base = {
    privacy: 'SHARED', publicListType: null, listType: 'regular', projectId: null, project: null, aiAgentsEnabled: null, color: null,
  }
  return [
    {
      ...base, id: SHARED, name: 'Shared', isVirtual: false, ownerId: olive.id, owner: olive,
      listMembers: roster.filter(r => r.listMemberships.length > 0)
        .map(user => ({ userId: user.id, role: 'member', agentWorkFrom: null, user })),
    },
    { ...base, id: FILTER, name: 'Filter', isVirtual: true, ownerId: vic.id, owner: vic, listMembers: [] },
  ]
}

beforeEach(() => {
  vi.clearAllMocks()
  vic = row('vic')
  roster = [
    olive, vic,
    builtIn('claude'), builtIn('copilot'), builtIn('gemini'), builtIn('openai'), builtIn('codex'),
    builtIn('muse', { listMemberships: [] }),
    personal('vics-claude', vic), personal('olives-claude', olive),
  ]
  agentModes({ claude: 'polling', copilot: 'polling', gemini: 'off', openai: 'polling' })
  vi.mocked(listConnections).mockResolvedValue(
    ['claude', 'codex', 'muse'].map(m => ({ status: 'active', actsAs: agentEmail(m) })) as never)
  vi.mocked(authenticateAPI).mockResolvedValue({
    userId: vic.id, source: 'session', scopes: ['*'], isAIAgent: false,
    user: { id: vic.id, email: vic.email, name: vic.name, isAIAgent: false },
  } as never)
  vi.mocked(prisma.user.findUnique).mockImplementation((async ({ where }: { where: { id: string } }) =>
    roster.find(r => r.id === where.id) ?? null) as never)
  vi.mocked(prisma.user.findMany).mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
    roster.filter(r => matchesWhere(r as never, where))) as never)
  vi.mocked(prisma.taskList.findMany).mockImplementation((async ({ where }: { where: Record<string, unknown> }) =>
    lists().filter(l => matchesWhere(l as never, where))) as never)
})

async function search(params: string): Promise<AssignableUser[]> {
  const response = await GET(new NextRequest(`http://localhost/api/v1/users/search?${params}`))
  expect(response.status).toBe(200)
  return (await response.json()).users
}

async function model(id: string, listIds: string[]) {
  const agent = roster.find(r => r.id === id)!
  const known = await loadKnownAgents(await loadAgentSettings(vic.id))
  const realLists = lists().filter(l => listIds.includes(l.id) && !l.isVirtual)
  return agentEligibility(agent, {
    ...known,
    onList: realLists.length > 0 ? realLists.some(l => l.listMembers.some(m => m.userId === id)) : undefined,
    personal: (await pickerAgents([agent], vic.id, listIds)).get(id),
  })
}

const write = (assigneeId: string, targetListIds: string[]) => authorizeAssigneeWrite({
  intent: { assigneeId }, actorId: vic.id, task: { id: 't', creatorId: vic.id, assigneeId: null },
  targetListIds, requireListMembership: true,
})
const create = (requested: string, targetListIds: string[]) => authorizeNewTaskAssignee({
  requested, resolved: requested, actorId: vic.id, targetListIds, requireListMembership: true,
})

type Where = 'shared list' | 'saved filter' | 'no list'
const PLACES: Record<Where, { params: string; listIds: string[]; writeTo: string[] }> = {
  'shared list': { params: `listIds=${SHARED}&includeAIAgents=true`, listIds: [SHARED], writeTo: [SHARED] },
  // A task made from a filter lands on no list.
  'saved filter': { params: `listIds=${FILTER}&includeAIAgents=true`, listIds: [FILTER], writeTo: [] },
  'no list': { params: 'includeAIAgents=true', listIds: [], writeTo: [] },
}

interface Case {
  name: string; id: string; where: Where; modes?: Record<string, string>
  visible: boolean; reason?: string; refusal?: string
}
const OFF = 'AGENT_NOT_CONNECTED'
const table: Case[] = [
  { name: 'connected', id: 'claude', where: 'shared list', visible: true },
  { name: 'connected', id: 'claude', where: 'saved filter', visible: true },
  { name: 'connected', id: 'claude', where: 'no list', visible: true },
  { name: 'disconnected, on the list', id: 'copilot', where: 'shared list', visible: true, reason: 'notConnected', refusal: 'AGENT_NOT_CONNECTED' },
  { name: 'disconnected', id: 'copilot', where: 'saved filter', visible: false, reason: 'notConnected', refusal: 'AGENT_NOT_CONNECTED' },
  { name: 'disconnected', id: 'copilot', where: 'no list', visible: false, reason: 'notConnected', refusal: 'AGENT_NOT_CONNECTED' },
  { name: 'Off', id: 'gemini', where: 'shared list', visible: false, reason: 'off', refusal: OFF },
  { name: 'Off', id: 'gemini', where: 'saved filter', visible: false, reason: 'off', refusal: OFF },
  { name: 'Off', id: 'gemini', where: 'no list', visible: false, reason: 'off', refusal: OFF },
  // AWTD-887: an agent need not be on the list to be assigned; the list's picker just leaves it out.
  { name: 'not on the list', id: 'muse', where: 'shared list', visible: false, reason: 'notOnList' },
  { name: 'own personal agent', id: 'vics-claude', where: 'shared list', visible: true },
  { name: 'own personal agent', id: 'vics-claude', where: 'no list', visible: true },
  { name: "somebody else's personal agent", id: 'olives-claude', where: 'shared list', visible: true, reason: 'notYours', refusal: 'AGENT_OWNER_ONLY' },
  { name: 'Codex, when Codex/OpenAI is Off', id: 'codex', where: 'shared list', modes: { openai: 'off' }, visible: false, reason: 'off', refusal: OFF },
  { name: 'OpenAI, when Codex/OpenAI is Off', id: 'openai', where: 'shared list', modes: { openai: 'off' }, visible: false, reason: 'off', refusal: OFF },
  { name: 'Codex, when the person runs it', id: 'codex', where: 'no list', visible: true },
]

describe('one eligibility decision (ADEV-1476)', () => {
  it.each(table)('$id: $name, $where', async ({ id, where, modes, visible, reason, refusal }) => {
    if (modes) agentModes(modes)
    const { params, listIds, writeTo } = PLACES[where]

    const answer = await model(id, listIds)
    expect(answer).toMatchObject({ id, visible, assignable: !refusal })
    expect(answer.reason).toBe(reason)

    const found = await search(params)
    const offered = offerableUsers(found).find(user => user.id === id)
    expect(!!offered).toBe(visible)
    if (offered) expect(isAssignable(offered)).toBe(!refusal)

    for (const result of [await write(id, writeTo), await create(id, writeTo)]) {
      expect(result.ok).toBe(!refusal)
      if (refusal) expect(result).toMatchObject({ code: refusal })
    }
  })

  it('says whose agent it is, and who it is', async () => {
    expect(await model('olives-claude', [SHARED])).toMatchObject({
      id: 'olives-claude', email: customAgentEmail('olives-claude'), owner: { id: 'olive' }, connection: 'connected',
    })
    expect(await model('claude', [SHARED])).toMatchObject({ email: agentEmail('claude'), owner: null })
  })

  it('refuses an Off agent in different words from a disconnected one', async () => {
    const error = async (id: string) => {
      const result = await write(id, [SHARED])
      return result.ok ? '' : result.error
    }
    expect(await error('gemini')).toMatch(/turned off/)
    expect(await error('copilot')).toMatch(/not connected/)
  })

  it.each(Object.entries(PLACES))('reads the agent settings once per search: %s', async (_name, { params }) => {
    await search(params)
    expect(getAgentExecutionModes).toHaveBeenCalledTimes(1)
    const services = vi.mocked(hasValidApiKey).mock.calls.map(([, service]) => service)
    expect(services.length).toBe(new Set(services).size)
  })
})
