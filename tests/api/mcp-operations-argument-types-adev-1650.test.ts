/**
 * ADEV-1650: /api/mcp/operations holds every argument to its type before an
 * operation runs.
 *
 * The first half runs the real route and middleware with the handlers replaced,
 * so "refused" means the operation was never dispatched. The second half runs
 * the handlers against the prisma mock, and checks that what follows an access
 * check uses the id of the row that check returned.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { row } from '../fixtures/prisma-rows'
import { mockGetServerSession, mockPrisma } from '../setup'

const dispatched = vi.hoisted(() => vi.fn())
vi.mock('@/app/api/mcp/operations/handlers', async importOriginal => {
  const actual = await importOriginal<Record<string, unknown>>()
  return Object.fromEntries(
    Object.entries(actual).map(([name, value]) => [
      name,
      typeof value === 'function' && name !== 'redactArgsForLogging'
        ? async (...args: unknown[]) => {
            dispatched(name, ...args)
            return { success: true }
          }
        : value,
    ]),
  )
})
vi.mock('@/lib/admin-auth', () => ({ isAdmin: async () => true }))
// More calls than a minute's allowance.
vi.mock('@/lib/rate-limiter', async importOriginal => ({
  ...(await importOriginal<object>()),
  withRateLimitAsync: () => async () => ({ allowed: true }),
}))

import { GET, POST } from '@/app/api/mcp/operations/route'
import { OPERATION_ARGS } from '@/app/api/mcp/operations/operation-args'
import { getTaskComments } from '@/app/api/mcp/operations/handlers/comment-operations'
import { addListMember } from '@/app/api/mcp/operations/handlers/member-operations'
import { getListTasks } from '@/app/api/mcp/operations/handlers/task-operations'

const USER = { id: 'user-1', email: 'user@example.com', name: 'User', isAIAgent: false }
const OBJECT = { not: '' }

const post = (operation: string, args: unknown) =>
  POST(new NextRequest('http://localhost/api/mcp/operations', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ operation, args }),
  }))

const get = (operation: string, args: unknown) =>
  GET(new NextRequest(
    `http://localhost/api/mcp/operations?operation=${operation}&args=${encodeURIComponent(JSON.stringify(args))}`,
  ))

beforeEach(() => {
  dispatched.mockClear()
  mockGetServerSession.mockResolvedValue({ user: USER, expires: '2099-01-01' })
  mockPrisma.user.findUnique.mockResolvedValue(row(USER))
})

/** A valid call of every operation that takes arguments. */
const VALID: Record<string, Record<string, unknown>> = {
  get_public_lists: { limit: 5, sortBy: 'recent' },
  copy_list: { listId: 'l', includeTasks: false },
  create_list: { list: { name: 'New' } },
  update_list: { listId: 'l', listUpdate: { name: 'New' } },
  delete_list: { listId: 'l' },
  get_list_tasks: { listId: 'l' },
  create_task: { listId: 'l', task: { title: 'T' } },
  update_task: { taskUpdate: { taskId: 't', completed: true } },
  get_task_details: { taskId: 't' },
  delete_task: { taskId: 't' },
  add_task_attachment: { taskId: 't', attachment: { name: 'a', url: 'https://example.test/a' } },
  get_list_members: { listId: 'l' },
  add_list_member: { listId: 'l', email: 'a@example.test', role: 'member' },
  update_list_member: { listId: 'l', memberId: 'm', role: 'admin' },
  remove_list_member: { listId: 'l', memberId: 'm' },
  add_comment: { taskId: 't', comment: { content: 'hi' } },
  get_task_comments: { taskId: 't' },
  delete_comment: { commentId: 'c' },
  get_repository_file: { repository: 'o/r', path: 'a.ts' },
  list_repository_files: { repository: 'o/r' },
  create_branch: { repository: 'o/r', baseBranch: 'main', newBranch: 'b' },
  commit_changes: { repository: 'o/r', branch: 'b', commitMessage: 'm', changes: [{ path: 'a', content: 'b' }] },
  create_pull_request: { repository: 'o/r', headBranch: 'b', baseBranch: 'main', title: 't', body: 'b' },
  merge_pull_request: { repository: 'o/r', prNumber: 1 },
  add_pull_request_comment: { repository: 'o/r', prNumber: 1, comment: 'c' },
  get_pull_request_comments: { repository: 'o/r', prNumber: 1 },
  get_repository_info: { repository: 'o/r' },
  deploy_to_staging: { repository: 'o/r', branch: 'b' },
  get_deployment_status: { deploymentId: 'd' },
  get_deployment_logs: { deploymentId: 'd' },
  get_deployment_errors: { deploymentId: 'd' },
  list_deployments: { repository: 'o/r' },
  update_user_settings: { settings: { reminderSettings: { defaultReminderTime: 30 } } },
}

/** Every id an operation takes, by path. */
const IDS: Array<[operation: string, path: string, required: boolean]> = [
  ['copy_list', 'listId', true],
  ['update_list', 'listId', true],
  ['update_list', 'listUpdate.defaultAssigneeId', false],
  ['delete_list', 'listId', true],
  ['get_list_tasks', 'listId', true],
  ['create_task', 'listId', false],
  ['create_task', 'lists.0', false],
  ['create_task', 'task.assigneeId', false],
  ['create_task', 'task.parentTaskId', false],
  ['create_task', 'task.waitOnTaskId', false],
  ['create_task', 'task.clientRequestId', false],
  ['update_task', 'taskUpdate.taskId', true],
  ['update_task', 'taskUpdate.assigneeId', false],
  ['update_task', 'taskUpdate.waitOnTaskId', false],
  ['get_task_details', 'taskId', true],
  ['delete_task', 'taskId', true],
  ['add_task_attachment', 'taskId', true],
  ['get_list_members', 'listId', true],
  ['add_list_member', 'listId', true],
  ['add_list_member', 'email', false],
  ['update_list_member', 'listId', true],
  ['update_list_member', 'memberId', true],
  ['remove_list_member', 'listId', true],
  ['remove_list_member', 'memberId', false],
  ['remove_list_member', 'email', false],
  ['add_comment', 'taskId', true],
  ['add_comment', 'aiAgentId', false],
  ['add_comment', 'comment.fileId', false],
  ['add_comment', 'comment.parentCommentId', false],
  ['get_task_comments', 'taskId', true],
  ['delete_comment', 'commentId', true],
  ['get_repository_info', 'repository', true],
  ['get_deployment_status', 'deploymentId', true],
]

/** `VALID[operation]` with one path replaced, or removed when `value` is undefined. */
function withValue(operation: string, path: string, value: unknown) {
  const args = structuredClone(VALID[operation])
  const keys = path.split('.')
  const last = keys.pop()!
  let at: Record<string, unknown> = args
  for (const key of keys) at = (at[key] ??= key === 'lists' ? [] : {}) as Record<string, unknown>
  if (value === undefined) delete at[last]
  else at[last] = value
  return args
}

describe('ADEV-1650: an id must be a string', () => {
  it.each(IDS)('%s refuses anything else as %s', async (operation, path) => {
    for (const value of [OBJECT, ['x'], 7, true]) {
      const res = await post(operation, withValue(operation, path, value))
      expect(res.status, JSON.stringify(value)).toBe(400)
      expect((await res.json()).error).toContain(path)
    }
    expect(dispatched).not.toHaveBeenCalled()
  })

  it.each(IDS.filter(([, , required]) => required))('%s refuses a missing, null or blank %s', async (operation, path) => {
    for (const value of [undefined, null, '', ' ']) {
      expect((await post(operation, withValue(operation, path, value))).status, String(value)).toBe(400)
    }
    expect(dispatched).not.toHaveBeenCalled()
  })

  it.each([
    ['get_task_comments', 'taskId'],
    ['get_task_details', 'taskId'],
    ['get_list_tasks', 'listId'],
    ['get_list_members', 'listId'],
    ['get_repository_info', 'repository'],
  ])('%s refuses it over GET too', async (operation, path) => {
    expect((await get(operation, { [path]: OBJECT })).status).toBe(400)
    expect((await get(operation, {})).status).toBe(400)
    expect(dispatched).not.toHaveBeenCalled()
  })
})

describe('ADEV-1650: nested values are held to their type', () => {
  it.each([
    ['create_task', 'task', 'text'],
    ['create_task', 'lists', { 0: 'l' }],
    ['create_task', 'task.title', OBJECT],
    ['create_task', 'task.dueDateTime', OBJECT],
    ['update_task', 'taskUpdate', []],
    ['update_task', 'taskUpdate.description', OBJECT],
    ['update_task', 'taskUpdate.priority', { increment: 1 }],
    ['add_comment', 'comment', 'text'],
    ['add_comment', 'comment.content', OBJECT],
    ['create_list', 'list.name', OBJECT],
    ['update_list', 'listUpdate', 'text'],
    ['update_list', 'listUpdate.githubRepositoryId', OBJECT],
    ['update_list', 'listUpdate.privacy', { set: 'PUBLIC' }],
    ['add_task_attachment', 'attachment.url', OBJECT],
    ['update_list_member', 'role', OBJECT],
    ['update_user_settings', 'settings.reminderSettings.defaultReminderTime', { increment: 1 }],
    ['commit_changes', 'changes.0.path', OBJECT],
    ['merge_pull_request', 'prNumber', '1/../2'],
  ])('%s refuses a wrong %s', async (operation, path, value) => {
    expect((await post(operation, withValue(operation, path, value))).status).toBe(400)
    expect(dispatched).not.toHaveBeenCalled()
  })
})

describe('ADEV-1650: a well-formed call is unchanged', () => {
  it.each(Object.entries(VALID))('%s runs', async (operation, args) => {
    expect((await post(operation, args)).status).toBe(200)
    expect(dispatched).toHaveBeenCalledTimes(1)
  })

  it('GET sends its flat values as strings', async () => {
    const res = await GET(new NextRequest(
      'http://localhost/api/mcp/operations?operation=get_list_tasks&listId=l&includeCompleted=true',
    ))
    expect(res.status).toBe(200)
    expect(dispatched).toHaveBeenCalledWith('getListTasks', undefined, 'l', USER.id, 'true')
  })

  it('a client may still send back a whole list, whose other fields nothing reads', async () => {
    const listUpdate = { name: 'New', owner: { id: 'o' }, listMembers: [{ userId: 'm' }], manualSortOrder: ['t1'] }
    expect((await post('update_list', { listId: 'l', listUpdate })).status).toBe(200)
    expect(dispatched).toHaveBeenCalledWith('updateList', undefined, 'l', listUpdate, USER.id)
  })

  it('a task with no assignee stated stays that way, and null stays null', async () => {
    await post('create_task', { task: { title: 'T', dueDateTime: null } })
    expect(dispatched).toHaveBeenCalledWith('createTask', undefined, [], { title: 'T', dueDateTime: null }, USER.id)
  })
})

it('ADEV-1650: every operation the route dispatches states its arguments', () => {
  const source = readFileSync(join(process.cwd(), 'app/api/mcp/operations/route.ts'), 'utf8')
  const operations = [...source.matchAll(/case '([a-z_]+)':/g)].map(match => match[1])
  expect(operations.length).toBeGreaterThan(30)
  expect([...OPERATION_ARGS.keys()].sort()).toEqual(operations.sort())
})

describe('ADEV-1650: after the access check, the checked row names what is read', () => {
  // The route module above sees the replaced handlers; these are the real ones.
  const where = (mock: { mock: { calls: unknown[][] } }) => (mock.mock.calls.at(-1)![0] as { where: unknown }).where

  it('getTaskComments', async () => {
    mockPrisma.task.findFirst.mockResolvedValue(row({ id: 'checked' }))
    mockPrisma.comment.findMany.mockResolvedValue([])
    await getTaskComments('', OBJECT as never, USER.id)
    expect(where(mockPrisma.comment.findMany)).toEqual({ taskId: 'checked' })
  })

  it('addListMember, when it changes an invitation', async () => {
    mockPrisma.taskList.findFirst.mockResolvedValue(row({ id: 'checked', ownerId: USER.id, listMembers: [], project: null }))
    // The caller, then nobody at the invited address.
    mockPrisma.user.findUnique.mockResolvedValueOnce(row(USER)).mockResolvedValue(null)
    const invitation = { updateMany: vi.fn().mockResolvedValue({ count: 1 }) }
    Object.assign(mockPrisma, { invitation })
    await addListMember('', OBJECT as never, 'invited@example.test', 'admin', USER.id)
    expect(where(invitation.updateMany)).toMatchObject({ listId: 'checked', email: 'invited@example.test' })
  })

  it('getListTasks', async () => {
    mockPrisma.taskList.findFirst.mockResolvedValue(row({ id: 'checked' }))
    mockPrisma.task.findMany.mockResolvedValue([])
    const answer = await getListTasks('', OBJECT as never, USER.id)
    expect(where(mockPrisma.task.findMany)).toMatchObject({ lists: { some: { id: 'checked' } } })
    expect(answer.listId).toBe('checked')
  })
})
