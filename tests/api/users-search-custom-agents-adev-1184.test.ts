/**
 * ADEV-1184: the assignee picker offered every user's Custom Agents (matched by the
 * address suffix), including ones the viewer never registered. Only the viewer's own
 * Custom Agents may be offered.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { agentEmail } from '@/lib/brand/agent-emails'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findMany: vi.fn(), findUnique: vi.fn() },
    taskList: { findMany: vi.fn() },
    task: { findFirst: vi.fn(), findUnique: vi.fn() },
    session: { findUnique: vi.fn() },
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
vi.mock('@/lib/session-utils', () => ({ getUnifiedSession: vi.fn() }))
vi.mock('@/lib/ai/assignable-agents', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/ai/assignable-agents')>()),
  getAssignableAgentEmails: () => [],
  getOfferableAgentEmails: vi.fn(async () => [agentEmail('claude')]),
  getNotConnectedAgentEmails: vi.fn(async () => [agentEmail('gemini'), agentEmail('copilot')]),
  getOffAgentEmails: vi.fn(async () => [agentEmail('gemini')]),
}))
vi.mock('@/lib/ai/ensure-agent-user', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/ensure-agent-user')>()),
  ensureOfferedAgentUsers: vi.fn(),
}))
vi.mock('@/lib/ai-agent-utils', () => ({ isCodingAgent: () => false }))
vi.mock('@/lib/api-key-cache', () => ({ hasValidApiKey: vi.fn(async () => false) }))

import { GET } from '@/app/api/v1/users/search/route'
import { prisma } from '@/lib/prisma'
import { getOfferableAgentEmails } from '@/lib/ai/assignable-agents'
import { authenticateAPI } from '@/lib/api-auth-middleware'

const mockPrisma = vi.mocked(prisma, true)

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(authenticateAPI).mockResolvedValue({
    userId: 'user-1', source: 'oauth', scopes: ['user:read'], isAIAgent: false,
    user: { id: 'user-1', email: 'u@example.com', name: 'U', isAIAgent: false },
  } as never)
  mockPrisma.taskList.findMany.mockResolvedValue([] as never)
  mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-1', name: 'U', email: 'u@example.com', image: null } as never)
  mockPrisma.user.findMany.mockImplementation((async (args: { where: unknown }) => {
    const where = JSON.stringify(args.where)
    // listMyCustomAgentUsers: only "mine" was registered by the viewer.
    if (where.includes('openclaw_worker')) {
      return [
        { id: 'mine', email: 'mine@x', name: 'Mine', image: null, createdAt: null, aiAgentConfig: JSON.stringify({ registeredBy: 'user-1' }) },
        { id: 'theirs', email: 'theirs@x', name: 'Theirs', image: null, createdAt: null, aiAgentConfig: JSON.stringify({ registeredBy: 'someone-else' }) },
      ]
    }
    return []
  }) as never)
})

describe('GET /api/v1/users/search Off agents (ADEV-1184)', () => {
  it('does not re-add an Off agent as "Connect to use" and does not call agents list members', async () => {
    mockPrisma.user.findMany.mockImplementation((async (args: { where: unknown }) => {
      const where = JSON.stringify(args.where)
      if (where.includes('openclaw_worker')) return []
      if (where.includes(agentEmail('copilot'))) {
        return [{ id: 'cop', email: agentEmail('copilot'), name: 'Copilot', image: null, isAIAgent: true, aiAgentType: 'copilot' }]
      }
      return []
    }) as never)
    const res = await GET(new NextRequest('http://localhost/api/v1/users/search?includeAIAgents=true'))
    const body = await res.json()
    const queries = mockPrisma.user.findMany.mock.calls.map(([args]) => JSON.stringify((args as { where: unknown }).where))
    expect(queries.some(w => w.includes(agentEmail('gemini')))).toBe(false)
    const cop = body.users.find((u: { id: string }) => u.id === 'cop')
    expect(cop.isListMember).toBe(false)
  })
})

describe('GET /api/v1/users/search custom agents (ADEV-1184)', () => {
  it('offers only Custom Agents the viewer registered, never by address suffix', async () => {
    await GET(new NextRequest('http://localhost/api/v1/users/search?includeAIAgents=true'))
    const offerQuery = mockPrisma.user.findMany.mock.calls
      .map(([args]) => JSON.stringify((args as { where: unknown }).where))
      .find(w => w.includes(agentEmail('claude')))!
    expect(offerQuery).toContain('"id":{"in":["mine"]}')
    expect(offerQuery).not.toContain('endsWith')
  })

  it('matches list-member agents by type, never by address suffix', async () => {
    mockPrisma.taskList.findMany.mockResolvedValue([{ id: 'list-1' }] as never)
    await GET(new NextRequest('http://localhost/api/v1/users/search?listIds=list-1'))
    const memberQuery = mockPrisma.user.findMany.mock.calls
      .map(([args]) => JSON.stringify((args as { where: unknown }).where))
      .find(w => w.includes('"isAIAgent":true') && w.includes('listMemberships'))
    expect(memberQuery).toBeDefined()
    expect(memberQuery).not.toContain('endsWith')
    expect(memberQuery).toContain('"aiAgentType":"openclaw_worker"')
  })

  it('offers only the list members: no offered or "Connect to use" agents beyond it', async () => {
    mockPrisma.taskList.findMany.mockResolvedValue([{ id: 'list-1' }] as never)
    const res = await GET(new NextRequest('http://localhost/api/v1/users/search?listIds=list-1&includeAIAgents=true'))
    expect(res.status).toBe(200)
    const queries = mockPrisma.user.findMany.mock.calls.map(([args]) => JSON.stringify((args as { where: unknown }).where))
    expect(queries.some(w => w.includes(agentEmail('claude')) && !w.includes('listMemberships'))).toBe(false)
    expect(queries.some(w => w.includes(agentEmail('copilot')) && !w.includes('listMemberships'))).toBe(false)
  })
})

describe('GET /api/v1/users/search on and off a list (ADEV-1190, ADEV-1202)', () => {
  const copilot = { id: 'cop', email: agentEmail('copilot'), name: 'Copilot', image: null, isAIAgent: true, aiAgentType: 'copilot' }
  const search = async (url: string) => (await (await GET(new NextRequest(url))).json()).users as
    Array<{ id: string; isOnList?: boolean }>

  it('marks an agent on the list, so it stays offered even with no connection', async () => {
    mockPrisma.taskList.findMany.mockResolvedValue([{ id: 'list-1' }] as never)
    mockPrisma.user.findMany.mockImplementation((async (args: { where: unknown }) => {
      const where = JSON.stringify(args.where)
      return where.includes('"isAIAgent":true') && where.includes('listMemberships') ? [copilot] : []
    }) as never)
    const users = await search('http://localhost/api/v1/users/search?includeAIAgents=true&listIds=list-1')
    expect(users.find(u => u.id === 'cop')?.isOnList).toBe(true)
  })

  it('offers agents to a task on no list or on a saved filter, and says nothing about lists', async () => {
    mockPrisma.user.findMany.mockImplementation((async (args: { where: unknown }) =>
      JSON.stringify(args.where).includes(agentEmail('copilot')) ? [copilot] : []) as never)
    const onNone = await search('http://localhost/api/v1/users/search?includeAIAgents=true')
    expect(onNone.find(u => u.id === 'cop')).toBeDefined()
    expect(onNone.find(u => u.id === 'cop')).not.toHaveProperty('isOnList')

    mockPrisma.taskList.findMany.mockImplementation((async (args: { where: { isVirtual?: boolean } }) =>
      args.where.isVirtual === false ? [] : [{ id: 'filter' }]) as never)
    const onFilter = await search('http://localhost/api/v1/users/search?includeAIAgents=true&listIds=filter')
    expect(onFilter.find(u => u.id === 'cop')).toBeDefined()
    expect(onFilter.find(u => u.id === 'cop')).not.toHaveProperty('isOnList')
  })

  it('offers a registered Custom Agent when every built-in agent is Off (ADEV-1202)', async () => {
    vi.mocked(getOfferableAgentEmails).mockResolvedValueOnce([])
    await search('http://localhost/api/v1/users/search?includeAIAgents=true')
    const queries = mockPrisma.user.findMany.mock.calls.map(([args]) => JSON.stringify((args as { where: unknown }).where))
    expect(queries.some(w => w.includes('"id":{"in":["mine"]}'))).toBe(true)
  })
})
