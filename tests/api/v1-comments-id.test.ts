import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {
    constructor(msg = 'Unauthorized') { super(msg); this.name = 'UnauthorizedError' }
  }
  class ForbiddenError extends Error {
    constructor(msg = 'Forbidden') { super(msg); this.name = 'ForbiddenError' }
  }
  return {
    authenticateAPI: vi.fn(),
    requireScopes: vi.fn(),
    UnauthorizedError,
    ForbiddenError,
    getDeprecationWarning: vi.fn(() => null),
  }
})

vi.mock('@/lib/sse-utils', () => ({
  broadcastToUsers: vi.fn(),
}))

vi.mock('@/lib/list-member-utils', () => ({
  getListMemberIds: vi.fn(() => []),
}))

vi.mock('@/lib/analytics-events', () => ({
  AnalyticsEventType: { COMMENT_DELETED: 'COMMENT_DELETED' },
  trackEventFromRequest: vi.fn(),
}))

import { GET, PUT, DELETE } from '@/app/api/v1/comments/[id]/route'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { prisma8 } from '../helpers/fake-prisma8'

const mockAuth = vi.mocked(authenticateAPI)

const authedUser = {
  userId: 'user-123',
  source: 'oauth' as const,
  scopes: ['comments:read', 'comments:write', 'comments:delete'],
  isAIAgent: false,
  user: { id: 'user-123', email: 'jon@example.com', name: 'Jon', isAIAgent: false },
}

function makeReq(method: 'GET' | 'PUT' | 'DELETE', body?: unknown): NextRequest {
  return new NextRequest('http://localhost/api/v1/comments/comment-1', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
}

const params = Promise.resolve({ id: 'comment-1' })

describe('GET /api/v1/comments/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prisma8.reset()
    mockAuth.mockResolvedValue(authedUser as any)
  })

  it('returns 404 when comment does not exist', async () => {
    prisma8.answer('Comment.first', null)
    const res = await GET(makeReq('GET'), { params } as any)
    expect(res.status).toBe(404)
  })

  it('returns 403 when caller is not on the parent task', async () => {
    prisma8.answer('Comment.first', {
      id: 'comment-1',
      authorId: 'someone-else',
      task: {
        id: 'task-1',
        creatorId: 'someone-else',
        assigneeId: null,
        lists: [{ id: 'list-1', ownerId: 'another-user', listMembers: [] }],
      },
    })

    const res = await GET(makeReq('GET'), { params } as any)
    expect(res.status).toBe(403)
  })

  it('returns the comment without exposing the parent task', async () => {
    prisma8.answer('Comment.first', {
      id: 'comment-1',
      content: 'hello',
      authorId: 'user-123',
      author: { id: 'user-123', name: 'Jon', email: 'jon@example.com', image: null },
      secureFiles: [],
      task: {
        id: 'task-1',
        creatorId: 'user-123',
        assigneeId: null,
        lists: [],
      },
    })

    const res = await GET(makeReq('GET'), { params } as any)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.comment.id).toBe('comment-1')
    expect(json.comment.content).toBe('hello')
    expect(json.comment.task).toBeUndefined()
    expect(json.meta).toMatchObject({ apiVersion: 'v1' })
  })
})

describe('PUT /api/v1/comments/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prisma8.reset()
    mockAuth.mockResolvedValue(authedUser as any)
  })

  it('returns 400 when content is missing', async () => {
    const res = await PUT(makeReq('PUT', {}), { params } as any)
    expect(res.status).toBe(400)
  })

  it('returns 400 for malformed JSON at the shared edge (task d59a8024)', async () => {
    const req = new NextRequest('http://localhost/api/v1/comments/comment-1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-json',
    })

    const res = await PUT(req, { params } as any)

    expect(res.status).toBe(400)
    await expect(res.json()).resolves.toEqual({ error: 'Invalid JSON body' })
  })

  it('returns 400 before Prisma when the route id is empty (task d59a8024)', async () => {
    const res = await PUT(
      makeReq('PUT', { content: 'updated' }),
      { params: Promise.resolve({ id: '' }) } as any,
    )

    expect(res.status).toBe(400)
    expect(prisma8.calls('Comment.first')).toEqual([])
  })

  it('returns 404 when comment is not found', async () => {
    prisma8.answer('Comment.first', null)
    const res = await PUT(makeReq('PUT', { content: 'updated' }), { params } as any)
    expect(res.status).toBe(404)
  })

  it('returns 403 when caller is not the author', async () => {
    prisma8.answer('Comment.first', { authorId: 'someone-else', task: { id: 'task-1', lists: [] } })
    const res = await PUT(makeReq('PUT', { content: 'updated' }), { params } as any)
    expect(res.status).toBe(403)
  })

  it('updates and returns the comment when caller is the author', async () => {
    prisma8.answer('Comment.first', {
      authorId: 'user-123',
      task: { id: 'task-1', title: 'T', creatorId: 'user-123', assigneeId: null, lists: [] },
    })
    prisma8.answer('Comment.updateFirst', {
      id: 'comment-1',
      content: 'updated',
      author: { id: 'user-123', name: 'Jon', email: 'jon@example.com', image: null },
      secureFiles: [],
    })

    const res = await PUT(makeReq('PUT', { content: 'updated' }), { params } as any)
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.comment.content).toBe('updated')
    expect(prisma8.calls('Comment.updateFirst')).toMatchObject([
      { where: [{ id: 'comment-1' }], args: [{ content: 'updated' }] },
    ])
  })
})

describe('DELETE /api/v1/comments/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    prisma8.reset()
    mockAuth.mockResolvedValue(authedUser as any)
  })

  it('returns 403 when caller has no permission path', async () => {
    prisma8.answer('Comment.first', {
      id: 'comment-1',
      authorId: 'someone-else',
      task: {
        id: 'task-1',
        title: 'T',
        creatorId: 'creator',
        assigneeId: 'assignee',
        lists: [{ id: 'list-1', ownerId: 'owner', listMembers: [] }],
      },
      author: { id: 'someone-else' },
    })

    const res = await DELETE(makeReq('DELETE'), { params } as any)
    expect(res.status).toBe(403)
  })

  it('deletes when caller is the comment author', async () => {
    prisma8.answer('Comment.first', {
      id: 'comment-1',
      authorId: 'user-123',
      task: {
        id: 'task-1',
        title: 'T',
        creatorId: 'creator',
        assigneeId: null,
        lists: [],
      },
      author: { id: 'user-123' },
    })
    prisma8.answer('Comment.deleteFirst', { id: 'comment-1' })

    const res = await DELETE(makeReq('DELETE'), { params } as any)
    expect(res.status).toBe(200)
    expect(prisma8.calls('Comment.deleteFirst')).toMatchObject([{ where: [{ id: 'comment-1' }] }])
  })

  it('deletes when caller is a list admin', async () => {
    prisma8.answer('Comment.first', {
      id: 'comment-1',
      authorId: 'someone-else',
      task: {
        id: 'task-1',
        title: 'T',
        creatorId: 'someone-else',
        assigneeId: null,
        lists: [{
          id: 'list-1',
          ownerId: 'owner',
          listMembers: [{ userId: 'user-123', role: 'admin' }],
        }],
      },
      author: { id: 'someone-else' },
    })
    prisma8.answer('Comment.deleteFirst', { id: 'comment-1' })

    const res = await DELETE(makeReq('DELETE'), { params } as any)
    expect(res.status).toBe(200)
  })
})
