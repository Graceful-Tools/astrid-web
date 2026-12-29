/**
 * ADEV-1147: the assignee picker dropped agents. The route took 5 per agent
 * query (no orderBy) and cut the merged list at 10, so agents past the cut
 * vanished without a trace. Every offered agent must come back.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
import { agentEmail } from '@/lib/brand/agent-emails'

const MAILBOXES = ['claude', 'codex', 'copilot', 'gemini', 'muse', 'neo', 'aria', 'zed']
const EMAILS = MAILBOXES.map(m => agentEmail(m))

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
vi.mock('@/lib/ai/assignable-agents', async importOriginal => {
  const { agentEmail: email } = await import('@/lib/brand/agent-emails')
  const all = ['claude', 'codex', 'copilot', 'gemini', 'muse', 'neo', 'aria', 'zed'].map(m => email(m))
  return {
    ...(await importOriginal<typeof import('@/lib/ai/assignable-agents')>()),
    getAssignableAgentEmails: () => all,
    getOfferableAgentEmails: vi.fn(async () => all),
    getNotConnectedAgentEmails: vi.fn(async () => []),
  }
})
vi.mock('@/lib/ai/ensure-agent-user', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/ensure-agent-user')>()),
  ensureOfferedAgentUsers: vi.fn(),
}))
vi.mock('@/lib/ai-agent-utils', () => ({ isCodingAgent: () => false }))
vi.mock('@/lib/api-key-cache', () => ({ hasValidApiKey: vi.fn(async () => false) }))

import { GET } from '@/app/api/v1/users/search/route'
import { prisma } from '@/lib/prisma'
import { authenticateAPI } from '@/lib/api-auth-middleware'

const mockPrisma = vi.mocked(prisma, true)
const agentRows = EMAILS.map((email, i) => ({
  id: `agent-${i}`, name: email.split('@')[0], email, image: null, isAIAgent: true, aiAgentType: 'coding_agent',
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(authenticateAPI).mockResolvedValue({
    userId: 'user-1', source: 'oauth', scopes: ['user:read'], isAIAgent: false,
    user: { id: 'user-1', email: 'u@example.com', name: 'U', isAIAgent: false },
  } as never)
  mockPrisma.taskList.findMany.mockResolvedValue([{ id: 'list-1' }] as never)
  mockPrisma.task.findFirst.mockResolvedValue(null as never)
  mockPrisma.user.findUnique.mockResolvedValue({ id: 'user-1', name: 'U', email: 'u@example.com', image: null } as never)
  // Honour `take` the way the database does.
  mockPrisma.user.findMany.mockImplementation((async (args: { where: unknown; take?: number }) => {
    if (!JSON.stringify(args.where).includes('isAIAgent')) return []
    return typeof args.take === 'number' ? agentRows.slice(0, args.take) : agentRows
  }) as never)
})

describe('GET /api/v1/users/search returns every offered agent (ADEV-1147)', () => {
  it('includeAIAgents returns all 8 agents, not the first 5', async () => {
    const res = await GET(new NextRequest('http://localhost/api/v1/users/search?includeAIAgents=true'))
    const body = await res.json()
    const agents = body.users.filter((u: { isAIAgent?: boolean }) => u.isAIAgent)
    expect(agents.map((a: { email: string }) => a.email).sort()).toEqual([...EMAILS].sort())
  })

  it('list-scoped search returns all 8 agents and still the viewer', async () => {
    const res = await GET(new NextRequest('http://localhost/api/v1/users/search?listIds=list-1'))
    const body = await res.json()
    const ids = body.users.map((u: { id: string }) => u.id)
    expect(ids.filter((id: string) => id.startsWith('agent-'))).toHaveLength(8)
    expect(ids).toContain('user-1')
  })
})
