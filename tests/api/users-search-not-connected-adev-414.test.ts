/**
 * ADEV-414: the assignee picker must not offer an agent with no connection as
 * assignable. The search route still returns it, flagged `isConnected: false`,
 * so the picker can say "Connect to use" instead of the agent silently missing.
 *
 * Mocks mirror tests/api/users-search-ensures-agent-rows.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { agentEmail } from '@/lib/brand/agent-emails'

const CLAUDE = agentEmail('claude')
const GEMINI = agentEmail('gemini')

vi.mock('@/lib/prisma', () => ({
  prisma: {
    user: { findMany: vi.fn(), findUnique: vi.fn() },
    taskList: { findMany: vi.fn() },
    task: { findFirst: vi.fn(), findUnique: vi.fn() },
    session: { findUnique: vi.fn() },
  },
}))

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {
    constructor(msg = 'Unauthorized') { super(msg); this.name = 'UnauthorizedError' }
  }
  class ForbiddenError extends Error {
    constructor(msg = 'Forbidden') { super(msg); this.name = 'ForbiddenError' }
  }
  return {
    authenticateAPI: vi.fn(), requireScopes: vi.fn(),
    getDeprecationWarning: vi.fn(() => null), UnauthorizedError, ForbiddenError,
  }
})

vi.mock('@/lib/session-utils', () => ({ getUnifiedSession: vi.fn() }))
vi.mock('@/lib/ai/assignable-agents', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/ai/assignable-agents')>()),
  getAssignableAgentEmails: () => [],
  getOfferableAgentEmails: vi.fn(async () => [CLAUDE]),
  getNotConnectedAgentEmails: vi.fn(async () => [GEMINI]),
  getOffAgentEmails: vi.fn(async () => []),
}))
vi.mock('@/lib/ai/ensure-agent-user', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/ensure-agent-user')>()),
  ensureOfferedAgentUsers: vi.fn(),
}))
vi.mock('@/lib/ai-agent-utils', () => ({ isCodingAgent: () => false }))
vi.mock('@/lib/api-key-cache', () => ({ hasValidApiKey: vi.fn(async () => false) }))

import { GET as v1Search } from '@/app/api/v1/users/search/route'
import { prisma } from '@/lib/prisma'
import { authenticateAPI } from '@/lib/api-auth-middleware'

const mockPrisma = vi.mocked(prisma, true)
const USER = 'user-1'

const agentRow = (id: string, email: string) => ({
  id, name: email.split('@')[0], email, image: null, isAIAgent: true, aiAgentType: 'coding_agent',
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(authenticateAPI).mockResolvedValue({
    userId: USER, source: 'oauth', scopes: ['user:read'], isAIAgent: false,
    user: { id: USER, email: 'u@example.com', name: 'U', isAIAgent: false },
  } as never)
  mockPrisma.taskList.findMany.mockResolvedValue([] as never)
  mockPrisma.task.findFirst.mockResolvedValue(null as never)
  mockPrisma.user.findUnique.mockResolvedValue(null as never)
  // Offered agents are queried by `email in offered`; not-connected ones by `email in notConnected`.
  mockPrisma.user.findMany.mockImplementation((async (args: { where: { AND: Array<{ OR?: Array<{ email?: { in?: string[] } }> }> } }) => {
    const wanted = JSON.stringify(args.where)
    if (wanted.includes(GEMINI)) return [agentRow('a-gemini', GEMINI)]
    if (wanted.includes(CLAUDE)) return [agentRow('a-claude', CLAUDE)]
    return []
  }) as never)
})

describe('GET /api/v1/users/search?includeAIAgents=true flags unconnected agents (ADEV-414)', () => {
  it('returns a Not connected agent with isConnected=false and a connected one with isConnected=true', async () => {
    const res = await v1Search(new NextRequest('http://localhost/api/v1/users/search?includeAIAgents=true'))
    const body = await res.json()

    expect(res.status, JSON.stringify(body)).toBe(200)
    const byEmail = Object.fromEntries(body.users.map((u: { email: string }) => [u.email, u]))
    expect(byEmail[CLAUDE]?.isConnected).toBe(true)
    expect(byEmail[GEMINI]?.isConnected).toBe(false)
  })
})
