import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { row, rowWith, rows, rowsWith } from '../fixtures/prisma-rows'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/mcp/operations/route'
import { broadcastToUsers } from '@/lib/sse-utils'
import { prisma8 } from '../helpers/fake-prisma8'

// Mock the SSE utils
vi.mock('@/lib/sse-utils', () => ({
  broadcastToUsers: vi.fn(),
}))

// Mock the auth config
vi.mock('@/lib/auth-config', () => ({
  authConfig: {},
}))

// Mock next-auth
vi.mock('next-auth', () => ({
  getServerSession: vi.fn(),
}))

// Mock Prisma
vi.mock('@/lib/prisma', () => ({
  prisma: {
    mCPToken: {
      findFirst: vi.fn(),
      update: vi.fn().mockResolvedValue({}),
    },
    taskList: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
    task: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}))

// Mock rate limiter
vi.mock('@/lib/rate-limiter', () => ({
  RATE_LIMITS: {
    MCP_OPERATIONS: {},
  },
  withRateLimitAsync: vi.fn(() => async () => ({
    allowed: true,
    headers: {},
  })),
}))

describe('MCP SSE Integration', () => {
  const mockMcpToken = {
    id: 'test-token-id',
    token: 'test-access-token',
    userId: 'test-user-id',
    listId: 'test-list-id',
    permissions: ['read', 'write'],
    isActive: true,
    expiresAt: null,
    user: {
      id: 'test-user-id',
      name: 'Test MCP User',
      email: 'test@example.com',
      isAIAgent: true,
      mcpEnabled: true,
    },
    list: {
      id: 'test-list-id',
      name: 'Test List',
      ownerId: 'test-user-id',
      listMembers: [],
    },
  }

  const mockTask = {
    id: 'test-task-id',
    title: 'Test Task',
    description: 'Test task description',
    priority: 1,
    completed: false,
    assigneeId: 'test-assignee-id',
    creatorId: 'test-user-id',
    dueDateTime: null,
    isPrivate: false,
    assignee: {
      id: 'test-assignee-id',
      name: 'Test Assignee',
      email: 'assignee@example.com',
    },
    creator: {
      id: 'test-user-id',
      name: 'Test Creator',
      email: 'creator@example.com',
    },
    // The shared create service (epic 9dedd8aa) reads the SSE audience off the
    // created task's own relations instead of issuing a second members query,
    // so the created row has to carry them — which is what it carries in
    // production.
    lists: [
      {
        id: 'test-list-id',
        name: 'Test List',
        ownerId: 'list-owner-id',
        owner: { id: 'list-owner-id' },
        listMembers: [
          { id: 'lm-1', listId: 'test-list-id', userId: 'admin-user-id', role: 'admin', user: { id: 'admin-user-id' } },
          { id: 'lm-2', listId: 'test-list-id', userId: 'member-user-id', role: 'member', user: { id: 'member-user-id' } },
        ],
      },
    ],
    createdAt: new Date(),
    updatedAt: new Date(),
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  describe('create_task operation', () => {
    it('should broadcast task_created SSE event', async () => {
      // Import the mocked prisma
      const { prisma } = await import('@/lib/prisma')

      // Mock Prisma operations
      vi.mocked(prisma.mCPToken.findFirst).mockResolvedValue(rowWith(mockMcpToken))
      vi.mocked(prisma.taskList.findMany).mockResolvedValue(rows([mockMcpToken.list]))
      vi.mocked(prisma.task.create).mockResolvedValue(rowWith(mockTask))

      // Mock list member retrieval
      vi.mocked(prisma.taskList.findFirst).mockResolvedValue(rowWith({
        ...mockMcpToken.list,
        owner: { id: 'list-owner-id' },
        listMembers: [
          {
            id: 'lm-1',
            listId: 'test-list-id',
            userId: 'admin-user-id',
            role: 'admin',
            user: { id: 'admin-user-id' }
          },
          {
            id: 'lm-2',
            listId: 'test-list-id',
            userId: 'member-user-id',
            role: 'member',
            user: { id: 'member-user-id' }
          }
        ],
      }))

      const request = new NextRequest('http://localhost:3000/api/mcp/operations', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'create_task',
          args: {
            accessToken: 'test-access-token',
            listId: 'test-list-id',
            task: {
              title: 'Test Task',
              description: 'Test task description',
              priority: 1,
            },
          },
        }),
      })

      await POST(request)

      // Verify broadcastToUsers was called with correct event
      expect(broadcastToUsers).toHaveBeenCalledWith(
        expect.arrayContaining(['list-owner-id', 'admin-user-id', 'member-user-id']),
        expect.objectContaining({
          type: 'task_created',
          timestamp: expect.any(String),
          data: expect.objectContaining({
            taskId: 'test-task-id',
            taskTitle: 'Test Task',
            taskPriority: 1,
            creatorName: 'Test MCP User',
            userId: 'test-user-id',
            listNames: ['Test List'],
            task: expect.objectContaining({
              id: 'test-task-id',
              title: 'Test Task',
              priority: 1,
            }),
          }),
        })
      )
    })
  })

  describe('update_task operation', () => {
    it('should broadcast task_updated SSE event', async () => {
      // Import the mocked prisma
      const { prisma } = await import('@/lib/prisma')

      // Mock Prisma operations
      vi.mocked(prisma.mCPToken.findFirst).mockResolvedValue(rowWith(mockMcpToken))
      vi.mocked(prisma.task.findFirst).mockResolvedValue(rowWith(mockTask))
      vi.mocked(prisma.task.update).mockResolvedValue(rowWith(mockTask))
      // The repeat rule reads the task it is completing.
      prisma8.answer('Task.first', { ...mockTask, repeating: 'never' })

      // Mock list member retrieval
      vi.mocked(prisma.taskList.findFirst).mockResolvedValue(rowWith({
        ...mockMcpToken.list,
        owner: { id: 'list-owner-id' },
        listMembers: [
          {
            id: 'lm-1',
            listId: 'test-list-id',
            userId: 'admin-user-id',
            role: 'admin',
            user: { id: 'admin-user-id' }
          },
          {
            id: 'lm-2',
            listId: 'test-list-id',
            userId: 'member-user-id',
            role: 'member',
            user: { id: 'member-user-id' }
          }
        ],
      }))

      const request = new NextRequest('http://localhost:3000/api/mcp/operations', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'update_task',
          args: {
            accessToken: 'test-access-token',
            taskUpdate: {
              taskId: 'test-task-id',
              title: 'Updated Task Title',
              completed: true,
            },
          },
        }),
      })

      await POST(request)

      // Verify broadcastToUsers was called with task_updated event
      // `task_completed`, not `task_updated`: this request completes an open
      // task, and the shared update verb (epic 9dedd8aa) distinguishes the two
      // the way v1 and the agent PATCH always have. MCP emitted a flat
      // `task_updated` for everything, so a completion arriving over MCP looked
      // like any other edit to every listening client.
      expect(broadcastToUsers).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          type: 'task_completed',
          timestamp: expect.any(String),
          // Lean payload — `{ taskId, task }` — the same one v1 and the agent
          // PATCH send. The flat duplicates MCP used to add are the web
          // route's compatibility fields and stay there (epic 9dedd8aa).
          data: expect.objectContaining({
            taskId: 'test-task-id',
            task: expect.objectContaining({ id: 'test-task-id' }),
          }),
        })
      )
    })
  })

  describe('add_comment operation', () => {
    it('should broadcast comment_created SSE event', async () => {
      const mockComment = {
        id: 'test-comment-id',
        content: 'Test comment content',
        type: 'TEXT' as const,
        createdAt: new Date(),
        author: {
          id: 'test-user-id',
          name: 'Test MCP User',
          email: 'test@example.com',
        },
      }

      // Import the mocked prisma
      const { prisma } = await import('@/lib/prisma')

      // Mock Prisma operations
      vi.mocked(prisma.mCPToken.findFirst).mockResolvedValue(rowWith(mockMcpToken))
      vi.mocked(prisma.task.findFirst).mockResolvedValue(rowWith({
        ...mockTask,
        lists: [{ id: 'test-list-id', name: 'Test List' }],
      }))
      prisma8.reset()
      prisma8.answer('Comment.create', mockComment)
      prisma8.answer('User.first', mockMcpToken.user)

      // Mock list member retrieval
      vi.mocked(prisma.taskList.findFirst).mockResolvedValue(rowWith({
        ...mockMcpToken.list,
        owner: { id: 'list-owner-id' },
        listMembers: [
          {
            id: 'lm-1',
            listId: 'test-list-id',
            userId: 'admin-user-id',
            role: 'admin',
            user: { id: 'admin-user-id' }
          },
          {
            id: 'lm-2',
            listId: 'test-list-id',
            userId: 'member-user-id',
            role: 'member',
            user: { id: 'member-user-id' }
          }
        ],
      }))

      const request = new NextRequest('http://localhost:3000/api/mcp/operations', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'add_comment',
          args: {
            accessToken: 'test-access-token',
            taskId: 'test-task-id',
            comment: {
              content: 'Test comment content',
              type: 'TEXT',
            },
          },
        }),
      })

      await POST(request)

      // Verify broadcastToUsers was called with comment_created event
      expect(broadcastToUsers).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          type: 'comment_created',
          timestamp: expect.any(String),
          data: expect.objectContaining({
            taskId: 'test-task-id',
            commentId: 'test-comment-id',
            commentContent: 'Test comment content',
            commenterName: 'Test MCP User',
            userId: 'test-user-id',
          }),
        })
      )
    })
  })

  describe('delete_task operation', () => {
    it('should broadcast task_deleted SSE event', async () => {
      // Import the mocked prisma
      const { prisma } = await import('@/lib/prisma')

      // Mock Prisma operations
      vi.mocked(prisma.mCPToken.findFirst).mockResolvedValue(rowWith(mockMcpToken))

      const taskWithLists = {
        ...mockTask,
        lists: [{
          id: 'test-list-id',
          name: 'Test List',
          color: '#3b82f6',
          privacy: 'PRIVATE' as const,
          listMembers: []
        }],
      }

      // Mock both findUnique (used to check if task exists) and findFirst (used for access check)
      vi.mocked(prisma.task.findUnique).mockResolvedValue(rowWith(taskWithLists))
      vi.mocked(prisma.task.findFirst).mockResolvedValue(rowWith(taskWithLists))
      vi.mocked(prisma.task.delete).mockResolvedValue(rowWith(mockTask))

      // Mock list member retrieval - this is called by getListMemberIdsByListId
      vi.mocked(prisma.taskList.findFirst).mockResolvedValue(rowWith({
        ...mockMcpToken.list,
        id: 'test-list-id',
        owner: { id: 'list-owner-id' },
        listMembers: [
          { id: 'lm-1', listId: 'test-list-id', userId: 'admin-user-id', role: 'admin', user: { id: 'admin-user-id' } },
          { id: 'lm-2', listId: 'test-list-id', userId: 'member-user-id', role: 'member', user: { id: 'member-user-id' } }
        ],
      }))

      const request = new NextRequest('http://localhost:3000/api/mcp/operations', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'delete_task',
          args: {
            accessToken: 'test-access-token',
            taskId: 'test-task-id',
          },
        }),
      })

      await POST(request)

      // Verify broadcastToUsers was called with task_deleted event
      expect(broadcastToUsers).toHaveBeenCalledWith(
        expect.any(Array),
        expect.objectContaining({
          type: 'task_deleted',
          timestamp: expect.any(String),
          data: expect.objectContaining({
            taskId: 'test-task-id',
            taskTitle: 'Test Task',
            deleterName: 'Test MCP User',
            userId: 'test-user-id',
            listNames: ['Test List'],
          }),
        })
      )
    })
  })

  describe('SSE broadcast error handling', () => {
    it('should not fail MCP operation if SSE broadcast fails', async () => {
      // Mock SSE broadcast to throw error
      vi.mocked(broadcastToUsers).mockImplementation(() => {
        throw new Error('SSE broadcast failed')
      })

      // Import the mocked prisma
      const { prisma } = await import('@/lib/prisma')

      // Mock Prisma operations for successful task creation
      vi.mocked(prisma.mCPToken.findFirst).mockResolvedValue(rowWith(mockMcpToken))
      vi.mocked(prisma.taskList.findMany).mockResolvedValue(rows([mockMcpToken.list]))
      vi.mocked(prisma.task.create).mockResolvedValue(rowWith(mockTask))

      const request = new NextRequest('http://localhost:3000/api/mcp/operations', {
        method: 'POST',
        body: JSON.stringify({
          operation: 'create_task',
          args: {
            accessToken: 'test-access-token',
            listId: 'test-list-id',
            task: {
              title: 'Test Task',
              description: 'Test task description',
              priority: 1,
            },
          },
        }),
      })

      const response = await POST(request)
      const result = await response.json()

      // MCP operation should still succeed despite SSE failure
      expect(result.success).toBe(true)
      expect(result.task).toBeDefined()
      expect(result.task.id).toBe('test-task-id')
    })
  })
})