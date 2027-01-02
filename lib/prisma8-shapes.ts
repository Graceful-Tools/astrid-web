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

type Models = Prisma8Client['orm']['public']

/** `taskUserSelect` in lib/user-select.ts. Never include a user without it: the rest is private. */
export const TASK_USER_COLUMNS = ['id', 'name', 'email', 'image', 'isAIAgent', 'aiAgentType'] as const

/** `SAFE_USER_SELECT`. */
export const SAFE_USER_COLUMNS = [...TASK_USER_COLUMNS, 'createdAt'] as const

/** `LIST_WITH_MEMBERS_INCLUDE`: what the permission helpers need to know about a list. */
const withAccess = (lists: Models['TaskList']) =>
  lists
    .include('owner', user => user.select(...TASK_USER_COLUMNS))
    .include('listMembers', members => members.include('user', user => user.select(...TASK_USER_COLUMNS)))
    // `PROJECT_ACCESS_INCLUDE` in lib/list-permissions.ts, which says why saved filters are left out.
    .include('project', project => project
      .select('id', 'ownerId')
      .include('members', members => members.select('userId', 'role'))
      .include('lists', siblings => siblings
        .where(list => list.isVirtual.neq(true))
        .select('id')
        .include('listMembers', members => members.select('userId'))))

export const listWithAccess = (models: Models) => withAccess(models.TaskList)

/** `TASK_PERMISSION_INCLUDE`: for the check before a write, never for a response. */
export const taskForPermission = (models: Models) =>
  models.Task
    .include('assignee', user => user.select(...TASK_USER_COLUMNS))
    .include('creator', user => user.select(...TASK_USER_COLUMNS))
    .include('lists', models.TaskList.fragment(withAccess))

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
