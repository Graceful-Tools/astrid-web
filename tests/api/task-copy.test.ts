import { describe, it, expect, beforeEach, vi } from 'vitest'
import { row, rowWith } from '../fixtures/prisma-rows'
import { NextRequest } from 'next/server'
import { POST } from '@/app/api/v1/tasks/[id]/copy/route'
import { authenticateAPI, UnauthorizedError } from '@/lib/api-auth-middleware'
import { mockPrisma } from '../setup'
import { listsRunBy } from '../utils/lists-run-by'

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {
    constructor(msg = 'Unauthorized') { super(msg); this.name = 'UnauthorizedError' }
  }
  class ForbiddenError extends Error {
    constructor(msg = 'Forbidden') { super(msg); this.name = 'ForbiddenError' }
  }
  return {
    authenticateAPI: vi.fn(), requireScopes: vi.fn(),
    UnauthorizedError, ForbiddenError, getDeprecationWarning: vi.fn(() => null),
  }
})

const mockAuth = vi.mocked(authenticateAPI)

// The copy is created through the bulk path (AWTD-1124), whose own side
// effects are tests/services/task-bulk-create.test.ts.
const createTasksInBulk = vi.hoisted(() => vi.fn())
vi.mock('@/services/task-bulk-create', () => ({ createTasksInBulk }))

// Mock NextRequest
const createMockRequest = (data?: unknown) => {
  const request = new NextRequest('http://localhost:3000/api/v1/tasks/test-task-id/copy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data ?? {}),
  })
  return request
}

// Mock RouteContextParams
const createMockContext = (id: string) => ({
  params: Promise.resolve({ id })
})

/** The caller created the source, so the source access check passes. */
const READABLE_SOURCE = { creatorId: 'test-user-id', assigneeId: null, isPrivate: false, lists: [] }

describe('Task Copy API', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockAuth.mockResolvedValue({
      userId: 'test-user-id',
      source: 'session',
      scopes: ['*'],
      isAIAgent: false,
      user: { id: 'test-user-id', name: 'Test User', email: 'test@example.com', isAIAgent: false },
    })
    // Mock user exists in database
    mockPrisma.user.findUnique.mockResolvedValue(row({
      id: 'test-user-id',
      name: 'Test User',
      email: 'test@example.com',
      image: 'test-image-url',
      createdAt: new Date(),
      updatedAt: new Date(),
      emailVerified: null
    }))

    // Mock list access validation - user has access to target list
    mockPrisma.taskList.findUnique.mockResolvedValue(row({
      id: 'target-list-id',
      name: 'Target List',
      ownerId: 'test-user-id',
      privacy: 'PRIVATE'
    }))
    mockPrisma.taskList.findMany.mockImplementation(listsRunBy('test-user-id') as never)
  })

  describe('POST /api/v1/tasks/[id]/copy', () => {
    it('should copy task with complete relations', async () => {
      const originalTask = {
        id: 'original-task-id',
        title: 'Original Task',
        description: 'Original Description',
        priority: 2,
        completed: false,
        repeating: 'never',
        repeatingData: null,
        isPrivate: false,
        assigneeId: 'other-user-id',
        creatorId: 'other-user-id',
        originalTaskId: null,
        dueDateTime: new Date('2025-12-25'),
        createdAt: new Date(),
        updatedAt: new Date(),
        comments: [],
        attachments: [],
        lists: [{ id: 'target-list-id', name: 'Target List' }]
      }

      const copiedTask = {
        id: 'copied-task-id',
        title: 'Original Task [copy]',
        description: 'Original Description',
        priority: 2,
        completed: false,
        repeating: 'never',
        repeatingData: null,
        isPrivate: false,
        assigneeId: 'test-user-id',
        creatorId: 'test-user-id',
        originalTaskId: 'original-task-id',
        dueDateTime: new Date('2025-12-25'),
        createdAt: new Date(),
        updatedAt: new Date()
      }

      const copiedTaskWithRelations = {
        ...copiedTask,
        assignee: { id: 'test-user-id', name: 'Test User', email: 'test@example.com' },
        creator: { id: 'test-user-id', name: 'Test User', email: 'test@example.com' },
        lists: [{ id: 'target-list-id', name: 'Target List' }],
        comments: [],
        attachments: []
      }

      // Mock the copyTask utility flow
      mockPrisma.task.findUnique
        .mockResolvedValueOnce(READABLE_SOURCE) // the source access check (AWTD-1530)
        .mockResolvedValueOnce(originalTask) // First call: copyTask utility fetches original
        .mockResolvedValueOnce(row({ creatorId: 'other-user-id' })) // Second call: stats invalidation fetches creator
        .mockResolvedValueOnce(copiedTaskWithRelations) // Third call: API fetches with relations

      createTasksInBulk.mockResolvedValue({ tasks: [copiedTask] })

      const requestData = {
        targetListId: 'target-list-id',
        preserveDueDate: true,
        preserveAssignee: false,
        includeComments: false
      }

      const request = createMockRequest(requestData)
      const context = createMockContext('original-task-id')
      const response = await POST(request, context)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.success).toBe(true)
      expect(data.task).toBeDefined()

      // Verify complete task data with relations is returned
      expect(data.task.id).toBe('copied-task-id')
      expect(data.task.title).toBe('Original Task [copy]')
      expect(data.task.lists).toHaveLength(1)
      expect(data.task.lists[0].id).toBe('target-list-id')
      expect(data.task.assignee).toBeDefined()
      expect(data.task.creator).toBeDefined()
      expect(data.task.originalTaskId).toBe('original-task-id')
    })

    it('should return 401 for unauthenticated user', async () => {
      mockAuth.mockRejectedValueOnce(new UnauthorizedError())

      const request = createMockRequest({})
      const context = createMockContext('original-task-id')
      const response = await POST(request, context)
      const data = await response.json()

      expect(response.status).toBe(401)
      expect(data.error).toBe('Unauthorized')
    })

    it('should return 403 when user does not have access to target list', async () => {
      // Somebody else's list, on which the caller holds a read-only seat (ADEV-1515)
      mockPrisma.taskList.findUnique.mockResolvedValueOnce(rowWith({
        id: 'unauthorized-list-id',
        ownerId: 'other-user-id',
        privacy: 'PRIVATE',
        listMembers: [{ userId: 'test-user-id', role: 'viewer' }],
      }))
      mockPrisma.task.findUnique.mockResolvedValueOnce(READABLE_SOURCE) // the source access check (AWTD-1530)

      const requestData = {
        targetListId: 'unauthorized-list-id',
        preserveDueDate: false
      }

      const request = createMockRequest(requestData)
      const context = createMockContext('original-task-id')
      const response = await POST(request, context)
      const data = await response.json()

      expect(response.status).toBe(403)
      expect(data.error).toContain("don't have permission")
    })

    it('should preserve due date when preserveDueDate is true', async () => {
      const dueDate = new Date('2025-12-31')
      const originalTask = {
        id: 'original-task-id',
        title: 'Task with due date',
        dueDateTime: dueDate,
        assigneeId: null,
        creatorId: 'other-user-id',
        comments: [],
        attachments: [],
        lists: [{ id: 'target-list-id' }]
      }

      const copiedTask = {
        id: 'copied-task-id',
        title: 'Task with due date [copy]',
        dueDateTime: dueDate,
        creatorId: 'test-user-id',
        originalTaskId: 'original-task-id'
      }

      const copiedTaskWithRelations = {
        ...copiedTask,
        creator: { id: 'test-user-id', name: 'Test User' },
        lists: [{ id: 'target-list-id' }],
        comments: [],
        attachments: []
      }

      mockPrisma.task.findUnique
        .mockResolvedValueOnce(READABLE_SOURCE) // the source access check (AWTD-1530)
        .mockResolvedValueOnce(originalTask) // First call: copyTask utility
        .mockResolvedValueOnce(row({ creatorId: 'other-user-id' })) // Second call: stats invalidation
        .mockResolvedValueOnce(copiedTaskWithRelations) // Third call: fetch with relations

      createTasksInBulk.mockResolvedValue({ tasks: [copiedTask] })

      const requestData = {
        targetListId: 'target-list-id',
        preserveDueDate: true
      }

      const request = createMockRequest(requestData)
      const context = createMockContext('original-task-id')
      const response = await POST(request, context)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.task.dueDateTime).toEqual(dueDate.toISOString())
    })

    it('should assign to user by default (not preserve assignee)', async () => {
      const originalTask = {
        id: 'original-task-id',
        title: 'Assigned Task',
        assigneeId: 'other-user-id',
        creatorId: 'other-user-id',
        comments: [],
        attachments: [],
        lists: [{ id: 'target-list-id' }]
      }

      const copiedTask = {
        id: 'copied-task-id',
        title: 'Assigned Task [copy]',
        assigneeId: 'test-user-id', // Assigned to copying user
        creatorId: 'test-user-id',
        originalTaskId: 'original-task-id'
      }

      const copiedTaskWithRelations = {
        ...copiedTask,
        assignee: { id: 'test-user-id', name: 'Test User' },
        creator: { id: 'test-user-id', name: 'Test User' },
        lists: [{ id: 'target-list-id' }],
        comments: [],
        attachments: []
      }

      mockPrisma.task.findUnique
        .mockResolvedValueOnce(READABLE_SOURCE) // the source access check (AWTD-1530)
        .mockResolvedValueOnce(originalTask) // First call: copyTask utility
        .mockResolvedValueOnce(row({ creatorId: 'other-user-id' })) // Second call: stats invalidation
        .mockResolvedValueOnce(copiedTaskWithRelations) // Third call: fetch with relations

      createTasksInBulk.mockResolvedValue({ tasks: [copiedTask] })

      const requestData = {
        targetListId: 'target-list-id',
        preserveAssignee: false // Default behavior
      }

      const request = createMockRequest(requestData)
      const context = createMockContext('original-task-id')
      const response = await POST(request, context)
      const data = await response.json()

      expect(response.status).toBe(200)
      expect(data.task.assigneeId).toBe('test-user-id')
      expect(data.task.assignee.id).toBe('test-user-id')
    })

    it('should not copy system comments (authorId: null)', async () => {
      const originalTask = {
        id: 'original-task-id',
        title: 'Task with comments',
        assigneeId: null,
        creatorId: 'other-user-id',
        comments: [
          { id: 'user-comment', content: 'User comment', authorId: 'user-1', createdAt: new Date() },
          { id: 'system-comment', content: 'System comment', authorId: null, createdAt: new Date() }
        ],
        attachments: [],
        lists: [{ id: 'target-list-id' }]
      }

      const copiedTask = {
        id: 'copied-task-id',
        title: 'Task with comments [copy]',
        creatorId: 'test-user-id',
        originalTaskId: 'original-task-id'
      }

      const copiedTaskWithRelations = {
        ...copiedTask,
        creator: { id: 'test-user-id', name: 'Test User' },
        lists: [{ id: 'target-list-id' }],
        comments: [
          { id: 'new-user-comment', content: 'User comment', authorId: 'user-1', createdAt: new Date() }
        ],
        attachments: []
      }

      mockPrisma.task.findUnique
        .mockResolvedValueOnce(READABLE_SOURCE) // the source access check (AWTD-1530)
        .mockResolvedValueOnce(originalTask) // First call: copyTask utility
        .mockResolvedValueOnce(row({ creatorId: 'other-user-id' })) // Second call: stats invalidation
        .mockResolvedValueOnce(copiedTaskWithRelations) // Third call: fetch with relations

      createTasksInBulk.mockResolvedValue({ tasks: [copiedTask] })

      const requestData = {
        targetListId: 'target-list-id',
        includeComments: true
      }

      const request = createMockRequest(requestData)
      const context = createMockContext('original-task-id')
      const response = await POST(request, context)
      const data = await response.json()

      expect(response.status).toBe(200)

      // Only the authored comment is carried over, with its author.
      const carried = createTasksInBulk.mock.calls[0][0].tasks[0].comments
      expect(carried).toEqual([{ content: 'User comment', authorId: 'user-1' }])
    })
  })
})
