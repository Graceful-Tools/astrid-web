/**
 * The shared row shapes of lib/task-query-utils.ts and services/task-includes.ts, for Prisma 8
 * (ADEV-1722). Same relations, same columns, so a route keeps its response when its query moves.
 *
 *   const db = await getPrisma8()
 *   const task = await taskFull(db.orm.public).where({ id }).first()
 *
 * Each takes the models, from the client or from a transaction's `tx`, and gives a query to filter.
 * tests/integration/postgres/prisma8-shared-pieces-adev-1722.test.ts holds every one to the answer
 * its Prisma 7 twin gives. Change both until the twin is deleted. The shapes of
 * lib/task-query-utils.ts that no query uses have no twin here.
 */
import type { CollectionRowOf } from '@prisma/orm-postgres/orm-client'
import type { Prisma8Client } from '@/lib/prisma8'
import { TASK_COMMENTS_RESPONSE_LIMIT } from '@/lib/task-query-utils'
import { TASK_USER_COLUMNS } from '@/lib/user-select'

export type Models = Prisma8Client['orm']['public']

/** `SAFE_USER_SELECT`. */
export const SAFE_USER_COLUMNS = [...TASK_USER_COLUMNS, 'createdAt'] as const

/** `PROJECT_ACCESS_INCLUDE` in lib/list-permissions.ts, which says why saved filters are left out. */
export const projectAccess = (models: Models) => models.Project.fragment(project => project
  .select('id', 'ownerId')
  .include('members', members => members.select('userId', 'role'))
  .include('lists', siblings => siblings
    .where(list => list.isVirtual.neq(true))
    .select('id')
    .include('listMembers', members => members.select('userId'))))

/** `LIST_PROJECT_PEOPLE` in lib/list-people.ts: a list's project as far as who is in it. */
export const projectPeople = (models: Models) => models.Project.fragment(project => project
  .select('ownerId')
  .include('members', members => members.select('userId', 'role')))

/** `LIST_WITH_MEMBERS_INCLUDE`: what the permission helpers need to know about a list. */
const withAccess = (models: Models) => models.TaskList.fragment(lists => lists
  .include('owner', user => user.select(...TASK_USER_COLUMNS))
  .include('listMembers', members => members.include('user', user => user.select(...TASK_USER_COLUMNS)))
  .include('project', projectAccess(models)))

export const listWithAccess = (models: Models) => models.TaskList.with(withAccess(models))

/** `SEAT_LIST_SELECT` in lib/custom-agents/agent-list-seats.ts. */
export const seatList = (models: Models) => models.TaskList.fragment(lists => lists
  .select('id', 'name', 'color', 'ownerId', 'isVirtual', 'listType', 'privacy', 'publicListType', 'projectId')
  .include('listMembers', members => members.select('userId', 'role'))
  .include('project', projectAccess(models)))

/** `PROJECT_LIST_SELECT` in lib/project-lists.ts. */
export const projectList = (models: Models) => models.TaskList.fragment(lists => lists
  .select('id', 'name', 'color', 'ownerId', 'isVirtual', 'listType', 'privacy', 'publicListType')
  .include('listMembers', members => members.select('userId', 'role')))

/**
 * `V1_LIST_READ_INCLUDE` in lib/lists/v1-list-shape.ts. Prisma 8 puts the number of tasks under
 * `tasks`; {@link withTaskCount} puts it where that shape has it.
 */
export const v1List = (models: Models) =>
  models.TaskList
    .include('owner', user => user.select(...TASK_USER_COLUMNS))
    .include('listMembers', members => members.include('user', user => user.select(...TASK_USER_COLUMNS)))
    .include('listInvites', invites => invites.select('id', 'listId', 'email', 'role', 'token', 'createdAt', 'createdBy'))
    .include('tasks', tasks => tasks.count())
    .include('project', projectPeople(models))

/** A row that counted its tasks, as Prisma 7's `_count: { select: { tasks: true } }` gives it. */
export const withTaskCount = <Row extends { tasks: number }>({ tasks, ...row }: Row) => ({ ...row, _count: { tasks } })

/** `TASK_PERMISSION_INCLUDE`: for the check before a write, never for a response. */
export const taskForPermission = (models: Models) =>
  models.Task
    .include('assignee', user => user.select(...TASK_USER_COLUMNS))
    .include('creator', user => user.select(...TASK_USER_COLUMNS))
    .include('lists', withAccess(models))

/** `TASK_FULL_INCLUDE`: a task as the API answers it, newest comments first. */
export const taskFull = (models: Models) =>
  taskForPermission(models)
    .include('comments', comments => comments
      .include('author', user => user.select(...TASK_USER_COLUMNS))
      .include('secureFiles')
      .orderBy(comment => comment.createdAt.desc())
      .limit(TASK_COMMENTS_RESPONSE_LIMIT))
    .include('attachments')
    .include('secureFiles')

/** `TASK_CREATE_INCLUDE`: for services/task.service.ts only, for the reason given there. */
export const taskCreated = (models: Models) =>
  models.Task
    .include('assignee', user => user.select(...TASK_USER_COLUMNS))
    .include('creator', user => user.select(...TASK_USER_COLUMNS))
    .include('lists', lists => lists
      .include('owner', user => user.select(...TASK_USER_COLUMNS))
      .include('listMembers', members => members.include('user', user => user.select(...TASK_USER_COLUMNS))))
    .include('comments', comments => comments.include('author', user => user.select(...TASK_USER_COLUMNS)))
    .include('attachments')

/** `TASK_UPDATE_EXISTING_INCLUDE`: the task before an update, for the event diff and change rules. */
export const taskBeforeUpdate = (models: Models) =>
  models.Task.include('lists', lists => lists
    .select('id', 'name', 'listType', 'privacy', 'publicListType', 'ownerId')
    .include('listMembers', members => members.select('userId', 'role')))

export type TaskFull = CollectionRowOf<ReturnType<typeof taskFull>>
export type TaskCreated = CollectionRowOf<ReturnType<typeof taskCreated>>
export type TaskBeforeUpdate = CollectionRowOf<ReturnType<typeof taskBeforeUpdate>>
export type ListWithAccess = CollectionRowOf<ReturnType<typeof listWithAccess>>
