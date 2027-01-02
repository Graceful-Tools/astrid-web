/**
 * Who may act on a task — the access rule, and the fetch that comes with it.
 *
 * Lifted out of services/task.service.ts (which re-exports both, so every caller is unchanged)
 * to keep that file inside the oversized-files ratchet (task 9377bc2c), the way
 * task-completion.ts and task-status-role.ts were.
 */
import { getPrisma8 } from '@/lib/prisma8'
import { taskPeopleIds } from '@/lib/list-people'
import { hasExplicitListRole } from '@/lib/list-permissions'
import { TASK_USER_COLUMNS } from '@/lib/user-select'

/**
 * The project half of what {@link userCanAccessTask} reads. A project's owner and members
 * have a role on every list in it, so a caller that loads a task's lists without this
 * refuses them silently (ADEV-1525). Use it as each list's `project`.
 *
 * It also carries the organization a public list belongs to, for callers that go on to ask
 * `canSeePublicList`. Not PROJECT_ACCESS_INCLUDE: its sibling lists' seats come without their
 * roles, which would let a read-only seat pass on the board's status lists.
 */
export const TASK_ACCESS_PROJECT = {
  select: {
    githubInstallationId: true,
    ownerId: true,
    members: { select: { userId: true, role: true } },
  },
} as const

export type TaskAccessResult =
  | { ok: true; task: NonNullable<Awaited<ReturnType<typeof findTask>>> }
  | { ok: false; status: 404 | 403; error: string }

/**
 * A task with the relations the access rule reads. NOT exported: fetching with this shape
 * and then hand-rolling the check is exactly the mistake this module exists to
 * prevent, so the only way to get the shape is to get the check with it.
 */
async function findTask(taskId: string) {
  const db = await getPrisma8()
  return db.orm.public.Task
    .where({ id: taskId })
    .include('creator', user => user.select(...TASK_USER_COLUMNS))
    .include('assignee', user => user.select(...TASK_USER_COLUMNS))
    .include('lists', lists => lists
      .include('owner', user => user.select(...TASK_USER_COLUMNS))
      .include('listMembers', members => members.include('user', user => user.select(...TASK_USER_COLUMNS)))
      // `TASK_ACCESS_PROJECT`.
      .include('project', project => project
        .select('githubInstallationId', 'ownerId')
        .include('members', members => members.select('userId', 'role'))))
    .first()
}

/** The people who read a task, as `taskPeopleIds` asks for them, and whether its lists are public. */
async function findReaders(taskId: string) {
  const db = await getPrisma8()
  return db.orm.public.Task
    .where({ id: taskId })
    .select('creatorId', 'assigneeId')
    .include('lists', lists => lists
      .select('privacy', 'ownerId')
      .include('listMembers', members => members.select('userId'))
      .include('project', project => project
        .select('ownerId')
        .include('members', members => members.select('userId', 'role'))))
    .first()
}

/**
 * Fetch a task only if `userId` may act on it.
 *
 * Access is creator, assignee, or an explicit role on any list the task is on.
 * Deliberately NOT public-list access: a PUBLIC list makes a task readable, and
 * every caller of this so far is doing something to the task rather than
 * reading it. A read path that should honour public lists needs its own
 * function rather than a boolean on this one — a flag here would let a caller
 * widen a write to public readers by passing the wrong argument.
 *
 * Returns 404 for a missing task and 403 for a forbidden one, matching what the
 * routes already returned, so adopting it does not change any response.
 */
export async function getTaskForUser(taskId: string, userId: string): Promise<TaskAccessResult> {
  const task = await findTask(taskId)

  if (!task) {
    return { ok: false, status: 404, error: 'Task not found' }
  }

  if (!userCanAccessTask(task, userId)) {
    return { ok: false, status: 403, error: 'Access denied' }
  }

  return { ok: true, task }
}

/**
 * Can everybody who reads `taskId` also open `otherTaskId`? Ask before writing anything about the
 * other task where the first one's readers will see it, such as a stored system comment: one
 * reader's access says nothing about the rest (ADEV-1628).
 *
 * `alsoReading` is anyone the caller knows reads the task, whatever its rows say. A task on a
 * PUBLIC list has readers nobody can list, so the answer there is no.
 */
export async function everyReaderCanOpen(args: {
  taskId: string
  otherTaskId: string
  alsoReading?: string[]
}): Promise<boolean> {
  const [task, other] = await Promise.all([
    findReaders(args.taskId),
    findTask(args.otherTaskId),
  ])
  if (!task || !other) return false
  if (task.lists.some(list => list.privacy === 'PUBLIC')) return false
  const readers = new Set([...taskPeopleIds(task), ...(args.alsoReading ?? [])])
  return [...readers].every(userId => userCanAccessTask(other, userId))
}

/** The minimum a task must carry for the access rule to be answerable. */
export interface TaskWithAccessRelations {
  creatorId?: string | null
  assigneeId?: string | null
  lists?: Array<{ ownerId?: string; listMembers?: unknown }> | null
}

/**
 * The access rule itself, for callers that ALREADY hold the task.
 *
 * Slice 2 (task 017a569a). Some routes reach a task as a relation of something
 * else — coding-workflow/status loads it through CodingTaskWorkflow — so
 * getTaskForUser would mean a second query for a row already in memory. They
 * were each re-spelling the three-way check instead.
 *
 * Exporting a predicate reopens the risk slice 1 closed by keeping the include
 * private: a caller can now pass a task fetched WITHOUT `lists.listMembers`,
 * and `hasExplicitListRole` would find no membership and deny a legitimate
 * member. That is the exact bug of task 73733c3d, and it is nasty because it
 * fails CLOSED — a denied member reads as a permissions quirk, not a missing
 * relation.
 *
 * So the shape is checked rather than trusted. A task whose lists were loaded
 * without their members THROWS here, loudly, at the call site that got it
 * wrong — instead of silently returning false in production. That makes the
 * predicate safer to export than the hand-rolled check it replaces, which had
 * no such guard.
 */
export function userCanAccessTask(task: TaskWithAccessRelations, userId: string): boolean {
  const lists = task.lists ?? []

  for (const list of lists) {
    if (list.listMembers === undefined) {
      throw new Error(
        'userCanAccessTask: task.lists was loaded without listMembers, so membership ' +
          'cannot be decided. Include lists: { include: { listMembers: true } }, or use ' +
          'getTaskForUser() which owns the shape.'
      )
    }
  }

  return (
    task.creatorId === userId ||
    task.assigneeId === userId ||
    lists.some(list => hasExplicitListRole({ id: userId }, list as never))
  )
}
