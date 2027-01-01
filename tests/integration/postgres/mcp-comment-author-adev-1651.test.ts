import type { PrismaClient } from '@prisma/client'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/mcp/operations/route'
import { hashMCPToken } from '@/lib/mcp-token'
import { buildListCreate, buildTaskCreate, buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * Regression for ADEV-1651: `add_comment` on /api/mcp/operations saved the comment
 * under whatever id the request sent as `aiAgentId`, a colleague's included. The
 * real route, middleware and rows: only the web session is stubbed.
 */
const getServerSession = vi.hoisted(() => vi.fn())
vi.mock('next-auth', async importOriginal => ({
  ...(await importOriginal<typeof import('next-auth')>()),
  getServerSession,
}))

let prisma: PrismaClient
const prefix = runPrefix('mcp-comment-author')
const id = {} as Record<'caller' | 'colleague' | 'agent' | 'otherAgent', string>
const UNBOUND = `astrid_mcp_${prefix}-unbound`
const BOUND = `astrid_mcp_${prefix}-bound`
let taskId: string

beforeAll(async () => {
  prisma = await connectAppPrisma()
  for (const name of ['caller', 'colleague', 'agent', 'otherAgent'] as const) {
    const isAIAgent = name === 'agent' || name === 'otherAgent'
    id[name] = (await prisma.user.create({
      data: buildUserCreate({ email: `${prefix}-${name}@example.test`, isAIAgent }),
    })).id
  }
  const list = await prisma.taskList.create({
    data: buildListCreate(id.caller, { listMembers: { create: { userId: id.colleague, role: 'member' } } }),
  })
  taskId = (await prisma.task.create({
    data: buildTaskCreate(id.caller, list.id, { title: `${prefix}-task`, isPrivate: false }),
  })).id
  for (const [token, agentUserId] of [[UNBOUND, null], [BOUND, id.agent]] as const) {
    await prisma.mCPToken.create({
      data: { token: hashMCPToken(token), userId: id.caller, agentUserId, permissions: ['read', 'write'] },
    })
  }
})

beforeEach(async () => {
  getServerSession.mockResolvedValue(null)
  await prisma.comment.deleteMany({ where: { taskId } })
})

afterAll(async () => {
  if (prisma) {
    await cleanupPrefix(prisma, prefix)
    await prisma.$disconnect()
  }
})

const comment = (accessToken: string | undefined, aiAgentId?: string) =>
  POST(new NextRequest('http://localhost/api/mcp/operations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      operation: 'add_comment',
      args: { accessToken, taskId, aiAgentId, comment: { content: 'Hello' } },
    }),
  }))

const signIn = () =>
  getServerSession.mockResolvedValue({ user: { id: id.caller }, expires: '2099-01-01' })

const authors = async () =>
  (await prisma.comment.findMany({ where: { taskId, authorId: { not: null } } })).map(row => row.authorId)

async function expectRefused(response: Response, reason: RegExp) {
  expect(await authors()).toEqual([])
  expect(response.status).toBe(400)
  expect((await response.json()).error).toMatch(reason)
}

describe('ADEV-1651: who an MCP add_comment is signed by', () => {
  it.each([['an unbound', UNBOUND], ['an agent-bound', BOUND]])(
    "refuses a colleague's id from %s access token", async (_name, token) => {
      await expectRefused(await comment(token, id.colleague), /agent-bound credential/)
    })

  it("refuses a colleague's id from a session", async () => {
    signIn()
    await expectRefused(await comment(undefined, id.colleague), /not an AI agent/)
  })

  it('refuses an id that names nobody', async () => {
    signIn()
    await expectRefused(await comment(undefined, 'nobody'), /user not found/)
  })

  it.each([['another agent', BOUND], ['any agent, when bound to none', UNBOUND]])(
    'refuses %s', async (_name, token) => {
      await expectRefused(await comment(token, id.otherAgent), /agent-bound credential/)
    })

  it('lets a credential bound to an agent comment as that agent, named or not', async () => {
    expect((await comment(BOUND, id.agent)).status).toBe(200)
    expect((await comment(BOUND)).status).toBe(200)
    expect(await authors()).toEqual([id.agent, id.agent])
  })

  it('signs as the caller when no agent is bound or named', async () => {
    expect((await comment(UNBOUND)).status).toBe(200)
    expect(await authors()).toEqual([id.caller])
  })
})
