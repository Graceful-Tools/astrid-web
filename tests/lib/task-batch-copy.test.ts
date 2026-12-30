/**
 * Task e0613ae5 — batch copy (one task → several lists), shared by
 * POST /api/tasks/copy and POST /api/v1/tasks/copy.
 *
 * The two routes were line-for-line identical; these tests pin the behaviour
 * that was already there. The assignee resolution gets the most attention
 * because `defaultAssigneeId` is a three-way setting whose `null` and
 * `"unassigned"` cases mean opposite things, and an extraction is exactly
 * where that would get flattened.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/prisma', () => ({
  prisma: {
    task: { findUnique: vi.fn(), create: vi.fn() },
    taskList: { findMany: vi.fn() },
  },
}))

// The create path's assignee gate (AWTD-891). Batch copy accepted a caller-
// supplied assignee with no check at all — AI agents included — so it is now
// asked here, and its answer is what these tests drive.
const { authorizeNewTaskAssignee } = vi.hoisted(() => ({ authorizeNewTaskAssignee: vi.fn() }))
vi.mock('@/services/assignee-authorization', () => ({
  authorizeNewTaskAssignee,
  // A default nobody refuses; tests/integration/postgres/personal-agents-adev-1378.test.ts has the refusals.
  defaultAssigneeFor: async (assigneeId: string | null) => assigneeId,
}))

// The copy is created through the bulk path (AWTD-1124).
const createTasksInBulk = vi.hoisted(() => vi.fn())
vi.mock('@/services/task-bulk-create', () => ({ createTasksInBulk }))

import { batchCopyTask } from '@/lib/task-batch-copy'
import { prisma } from '@/lib/prisma'

const mockPrisma = vi.mocked(prisma, true)
const USER = 'user-1'

function baseArgs(overrides: Record<string, unknown> = {}) {
  return {
    userId: USER,
    taskId: 'task-1',
    targetListIds: ['list-a'],
    assigneeProvided: false,
    ...overrides,
  }
}

function sourceTask(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task-1', title: 'T', description: null, priority: 1,
    repeating: null, isPrivate: false, dueDateTime: null, isAllDay: false,
    assigneeId: null, creatorId: USER,
    // listMembers is present on every fixture because Prisma always returns
    // it — the route fetches `lists: { include: { listMembers: true } }`.
    // Omitting it here modelled a shape production cannot produce, so the
    // access assertions below were being made against an impossible input.
    lists: [{ id: 'src', ownerId: USER, privacy: 'PRIVATE', listMembers: [] }],
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mockPrisma.task.findUnique.mockResolvedValue(sourceTask() as never)
  mockPrisma.taskList.findMany.mockResolvedValue(
    [{ id: 'list-a', name: 'A', ownerId: USER, defaultAssigneeId: null }] as never
  )
  createTasksInBulk.mockResolvedValue({ tasks: [{ id: "copy-1" }] })
  authorizeNewTaskAssignee.mockResolvedValue({ ok: true })
})

describe('batchCopyTask (task e0613ae5)', () => {
  it('rejects a request with no taskId or no target lists', async () => {
    expect(await batchCopyTask(baseArgs({ taskId: undefined })))
      .toMatchObject({ ok: false, status: 400 })
    expect(await batchCopyTask(baseArgs({ targetListIds: [] })))
      .toMatchObject({ ok: false, status: 400 })
    expect(createTasksInBulk).not.toHaveBeenCalled()
  })

  it('404s on a task that does not exist', async () => {
    mockPrisma.task.findUnique.mockResolvedValue(null as never)

    expect(await batchCopyTask(baseArgs())).toMatchObject({ ok: false, status: 404 })
  })

  it('forbids copying a private task the caller has no relationship to', async () => {
    mockPrisma.task.findUnique.mockResolvedValue(
      sourceTask({ creatorId: 'someone-else', lists: [{ id: 'src', ownerId: 'someone-else', privacy: 'PRIVATE', listMembers: [] }] }) as never
    )

    expect(await batchCopyTask(baseArgs())).toMatchObject({ ok: false, status: 403, error: 'Forbidden' })
    expect(createTasksInBulk).not.toHaveBeenCalled()
  })

  it('allows copying a stranger\'s task when it sits on a PUBLIC list', async () => {
    mockPrisma.task.findUnique.mockResolvedValue(
      sourceTask({ creatorId: 'someone-else', lists: [{ id: 'src', ownerId: 'someone-else', privacy: 'PUBLIC', listMembers: [] }] }) as never
    )

    expect((await batchCopyTask(baseArgs())).ok).toBe(true)
  })

  it('re-privatises a public list\'s task when the task itself is private', async () => {
    mockPrisma.task.findUnique.mockResolvedValue(
      sourceTask({ creatorId: 'someone-else', isPrivate: true, lists: [{ id: 'src', ownerId: 'someone-else', privacy: 'PUBLIC', listMembers: [] }] }) as never
    )

    expect(await batchCopyTask(baseArgs())).toMatchObject({ ok: false, status: 403 })
  })

  it('forbids the whole copy when ANY target list is inaccessible', async () => {
    const mine = { id: 'list-a', name: 'A', ownerId: USER, defaultAssigneeId: null }
    const theirs = { id: 'list-b', name: 'B', ownerId: 'someone-else', privacy: 'PRIVATE', listMembers: [], defaultAssigneeId: null }
    const collaborative = { ...theirs, privacy: 'PUBLIC', publicListType: 'collaborative' }
    // Missing, someone else's, and a collaborative public one: this form needs a role on every target.
    for (const second of [[], [theirs], [collaborative]]) {
      mockPrisma.taskList.findMany.mockResolvedValue([mine, ...second] as never)
      const result = await batchCopyTask(baseArgs({ targetListIds: ['list-a', 'list-b'] }))
      expect(result).toMatchObject({ ok: false, status: 403 })
    }
    expect(createTasksInBulk).not.toHaveBeenCalled()
  })

  describe('assignee resolution', () => {
    const assigneeOf = () =>
      createTasksInBulk.mock.calls[0][0].tasks[0].data.assigneeId

    it('honours an explicit assigneeId', async () => {
      await batchCopyTask(baseArgs({ assigneeProvided: true, assigneeId: 'someone' }))
      expect(assigneeOf()).toBe('someone')
    })

    it('honours an explicit null assignee over the list default', async () => {
      // An explicit null means "nobody" and must not fall through to the
      // list's default — which is why the caller passes assigneeProvided
      // instead of us testing assigneeId for null.
      mockPrisma.taskList.findMany.mockResolvedValue(
        [{ id: 'list-a', name: 'A', ownerId: USER, defaultAssigneeId: 'default-person' }] as never
      )

      await batchCopyTask(baseArgs({ assigneeProvided: true, assigneeId: null }))

      expect(assigneeOf()).toBeNull()
    })

    it('treats a null list default as "the copier"', async () => {
      await batchCopyTask(baseArgs())
      expect(assigneeOf()).toBe(USER)
    })

    it('treats the literal "unassigned" default as nobody', async () => {
      mockPrisma.taskList.findMany.mockResolvedValue(
        [{ id: 'list-a', name: 'A', ownerId: USER, defaultAssigneeId: 'unassigned' }] as never
      )

      await batchCopyTask(baseArgs())

      expect(assigneeOf()).toBeNull()
    })

    it('uses a specific list default assignee', async () => {
      mockPrisma.taskList.findMany.mockResolvedValue(
        [{ id: 'list-a', name: 'A', ownerId: USER, defaultAssigneeId: 'default-person' }] as never
      )

      await batchCopyTask(baseArgs())

      expect(assigneeOf()).toBe('default-person')
    })

    it('takes the default from the FIRST target list only', async () => {
      mockPrisma.taskList.findMany.mockResolvedValue([
        { id: 'list-a', name: 'A', ownerId: USER, defaultAssigneeId: 'first-default' },
        { id: 'list-b', name: 'B', ownerId: USER, defaultAssigneeId: 'second-default' },
      ] as never)

      await batchCopyTask(baseArgs({ targetListIds: ['list-a', 'list-b'] }))

      expect(assigneeOf()).toBe('first-default')
    })
  })

  it('connects the copy to every target list and records its origin', async () => {
    mockPrisma.taskList.findMany.mockResolvedValue([
      { id: 'list-a', name: 'A', ownerId: USER, defaultAssigneeId: null },
      { id: 'list-b', name: 'B', ownerId: USER, defaultAssigneeId: null },
    ] as never)

    await batchCopyTask(baseArgs({ targetListIds: ['list-a', 'list-b'] }))

    const { actorId, tasks } = createTasksInBulk.mock.calls[0][0]
    expect(tasks[0].listIds).toEqual(['list-a', 'list-b'])
    expect(tasks[0].data.originalTaskId).toBe('task-1')
    expect(tasks[0].data.sourceListId).toBe('src')
    // The creator is the actor — the bulk path writes it.
    expect(actorId).toBe(USER)
  })
})

describe('list membership must be visible to the access check (task 73733c3d)', () => {
  it('loads listMembers with the source task', async () => {
    // This asserts the QUERY, not the logic, and that is deliberate: the bug is
    // that `include: { lists: true }` returns bare TaskList rows with no
    // listMembers, so hasExplicitListRole resolves membership from a relation
    // that was never fetched and only the OWNER ever passes. A test that fed a
    // hand-built list WITH listMembers into the mock would pass against the
    // broken code, because the mock returns whatever it is told regardless of
    // the include.
    await batchCopyTask(baseArgs())

    const include = (mockPrisma.task.findUnique.mock.calls[0][0] as never as {
      include: { lists: unknown }
    }).include

    expect(include.lists).toMatchObject({ include: { listMembers: true } })
  })

  it('lets a plain member of the source list copy a private task', async () => {
    // Bob is neither creator nor assignee; he is a member of the list the task
    // sits on. He can see the task in the UI, so he must be able to copy it.
    mockPrisma.task.findUnique.mockResolvedValue(
      sourceTask({
        creatorId: 'alice',
        assigneeId: null,
        lists: [{
          id: 'src',
          ownerId: 'alice',
          privacy: 'PRIVATE',
          listMembers: [{ userId: USER, role: 'member' }],
        }],
      }) as never
    )

    expect((await batchCopyTask(baseArgs())).ok).toBe(true)
  })

  it('still refuses a non-member', async () => {
    mockPrisma.task.findUnique.mockResolvedValue(
      sourceTask({
        creatorId: 'alice',
        assigneeId: null,
        lists: [{ id: 'src', ownerId: 'alice', privacy: 'PRIVATE', listMembers: [] }],
      }) as never
    )

    expect(await batchCopyTask(baseArgs())).toMatchObject({ ok: false, status: 403 })
  })
})

describe('batch copy applies the assignee rule (spec §5.2 step 5)', () => {
  it('asks the create-path gate about a caller-supplied assignee', async () => {
    await batchCopyTask(baseArgs({ assigneeId: 'agent-1', assigneeProvided: true, targetListIds: ['list-a'] }))

    expect(authorizeNewTaskAssignee).toHaveBeenCalledWith({
      requested: 'agent-1',
      resolved: 'agent-1',
      actorId: USER,
      targetListIds: ['list-a'],
      requireListMembership: false,
    })
  })

  it('refuses the copy when the gate refuses the assignee', async () => {
    authorizeNewTaskAssignee.mockResolvedValue({
      ok: false, status: 403, error: 'Only the task creator, or a list owner or admin, can assign an AI agent to this task',
    })

    const result = await batchCopyTask(baseArgs({ assigneeId: 'agent-1', assigneeProvided: true }))

    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(createTasksInBulk).not.toHaveBeenCalled()
  })
})

