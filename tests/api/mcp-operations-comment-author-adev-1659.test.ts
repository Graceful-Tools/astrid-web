/**
 * ADEV-1659: `add_comment` on /api/mcp/operations decides its author with the
 * same helpers as POST /api/v1/tasks/:id/comments (lib/ai-agent-author.ts).
 *
 * The REAL route, middleware, handler and helpers run against the prisma mock;
 * only the comment service is replaced, so the author it is given is the result.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { row } from '../fixtures/prisma-rows'
import { mockGetServerSession, mockPrisma } from '../setup'

const createComment = vi.hoisted(() => vi.fn())
vi.mock('@/services/comment.service', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createCommentWithSideEffects: createComment,
}))
vi.mock('@/lib/custom-agents/agents-of-kind', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  personalSigner: vi.fn(async () => null),
}))

import { POST } from '@/app/api/mcp/operations/route'
import { mcpTokenLookup } from '@/lib/mcp-token'

const CALLER = { id: 'caller-1', email: 'caller@example.com', name: 'Caller', isAIAgent: false }
const PERSON = { id: 'person-1', email: 'person@example.com', name: 'Person', isAIAgent: false }
const AGENT = { id: 'agent-1', email: 'agent@example.com', name: 'Agent', isAIAgent: true }
const OTHER_AGENT = { id: 'agent-2', email: 'other@example.com', name: 'Other agent', isAIAgent: true }
const USERS = [CALLER, PERSON, AGENT, OTHER_AGENT]

const UNBOUND = 'astrid_mcp_' + 'a'.repeat(64)
const BOUND = 'astrid_mcp_' + 'b'.repeat(64)
const TOKENS = [
  { token: UNBOUND, agentUser: null },
  { token: BOUND, agentUser: AGENT },
]

const post = (args: object) =>
  POST(new NextRequest('http://localhost/api/mcp/operations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      operation: 'add_comment',
      args: { taskId: '11111111-1111-4111-8111-111111111111', comment: { content: 'hello' }, ...args },
    }),
  }))

const signedAs = (authorId: string) => {
  expect(createComment).toHaveBeenCalledTimes(1)
  expect(createComment.mock.calls[0][0]).toMatchObject({ authorId })
}

async function expectRefused(args: object) {
  const res = await post(args)
  expect(res.status).toBe(400)
  expect((await res.json()).error).toMatch(/aiAgentId/)
  expect(createComment).not.toHaveBeenCalled()
}

beforeEach(() => {
  createComment.mockReset()
  createComment.mockResolvedValue({ kind: 'created', comment: { id: 'comment-1', content: 'hello', secureFiles: [] } })
  mockGetServerSession.mockResolvedValue(null)
  mockPrisma.user.findUnique.mockImplementation((async (query: { where: { id?: string } }) => {
    const found = USERS.find(user => user.id === query.where.id)
    return found ? row(found) : null
  }) as never)
  mockPrisma.task.findFirst.mockResolvedValue(row({
    id: '11111111-1111-4111-8111-111111111111', title: 'A task', creatorId: CALLER.id, assigneeId: null, assignee: null, lists: [],
  }) as never)
  mockPrisma.mCPToken.findFirst.mockImplementation((async (query: { where: { token: { in: string[] } } }) => {
    const found = TOKENS.find(({ token }) =>
      mcpTokenLookup(token).some(stored => query.where.token.in.includes(stored)))
    return found
      ? row({
          id: 'token-row', userId: CALLER.id, user: CALLER, agentUser: found.agentUser, agentMailbox: null,
          permissions: ['read', 'write'], scope: null, lastUsedAt: new Date(),
        })
      : null
  }) as never)
})

describe('ADEV-1659: add_comment with an access token', () => {
  it.each([
    ['a person', PERSON.id],
    ['an agent the token is not bound to', AGENT.id],
  ])('refuses %s as the author', async (_who, aiAgentId) => {
    await expectRefused({ accessToken: UNBOUND, aiAgentId })
  })

  it('signs as the token owner when no author is named', async () => {
    expect((await post({ accessToken: UNBOUND })).status).toBe(200)
    signedAs(CALLER.id)
  })

  it.each([[undefined], [AGENT.id]])('bound to an agent, signs as that agent (aiAgentId %j)', async aiAgentId => {
    expect((await post({ accessToken: BOUND, aiAgentId })).status).toBe(200)
    signedAs(AGENT.id)
  })

  it.each([[OTHER_AGENT.id], [PERSON.id]])('bound to an agent, refuses %s', async aiAgentId => {
    await expectRefused({ accessToken: BOUND, aiAgentId })
  })
})

describe('ADEV-1659: add_comment with a session', () => {
  beforeEach(() => {
    mockGetServerSession.mockResolvedValue({ user: CALLER, expires: '2099-01-01' })
  })

  it.each([[PERSON.id], ['nobody']])('refuses %s as the author', async aiAgentId => {
    await expectRefused({ aiAgentId })
  })

  it('signs as an AI agent it names, as on v1', async () => {
    expect((await post({ aiAgentId: AGENT.id })).status).toBe(200)
    signedAs(AGENT.id)
  })

  it('signs as the person when no author is named', async () => {
    expect((await post({})).status).toBe(200)
    signedAs(CALLER.id)
  })
})
