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

type Models = Prisma8Client['orm']['public']

/** `SAFE_USER_SELECT`. */
export const SAFE_USER_COLUMNS = [...TASK_USER_COLUMNS, 'createdAt'] as const

/** The relations of `PROJECT_ACCESS_INCLUDE` (lib/list-permissions.ts, which says why saved filters are left out). */
const withProjectPeople = (projects: Models['Project']) =>
  projects
    .include('members', members => members.select('userId', 'role'))
    .include('lists', siblings => siblings
      .where(list => list.isVirtual.neq(true))
      .select('id')
      .include('listMembers', members => members.select('userId')))

/** `PROJECT_ACCESS_INCLUDE`: what a permission check needs to know about a list's project. */
export const projectAccess = (models: Models) =>
  models.Project.fragment(projects => withProjectPeople(projects).select('id', 'ownerId'))

/** The same with its name and goals, for lib/goals-guardrails.ts. */
export const projectAccessWithGoals = (models: Models) =>
  models.Project.fragment(projects => withProjectPeople(projects).select('id', 'ownerId', 'name', 'goalsAndGuardrails'))

/** `LIST_WITH_MEMBERS_INCLUDE`: what the permission helpers need to know about a list. */
const withAccess = (models: Models) => (lists: Models['TaskList']) =>
  lists
    .include('owner', user => user.select(...TASK_USER_COLUMNS))
    .include('listMembers', members => members.include('user', user => user.select(...TASK_USER_COLUMNS)))
    .include('project', projectAccess(models))

export const listWithAccess = (models: Models) => withAccess(models)(models.TaskList)

/** `LIST_PROJECT_PEOPLE` in lib/list-people.ts: a project's owner and members, with their roles. */
export const projectPeople = (models: Models) =>
  models.Project.fragment(project => project
    .select('ownerId')
    .include('members', members => members.select('userId', 'role')))

/** `LIST_PEOPLE_SELECT` in lib/list-people.ts: who is on a list. */
export const listPeople = (models: Models) =>
  models.TaskList.fragment(list => list
    .select('ownerId')
    .include('listMembers', members => members.select('userId'))
    .include('project', projectPeople(models)))

/** A list with its seats and `TASK_ACCESS_PROJECT` (services/task-access.ts): a role, and a public list's organization. */
export const listForAccess = (models: Models) =>
  models.TaskList.fragment(list => list
    .include('listMembers')
    .include('project', project => project
      .select('githubInstallationId', 'ownerId')
      .include('members', members => members.select('userId', 'role'))))

/** A chat message as the chat routes answer it. */
export const chatMessageFull = (models: Models) =>
  models.ChatMessage
    .include('author', user => user.select(...TASK_USER_COLUMNS))
    .include('secureFiles', files => files.select('id', 'originalName', 'mimeType', 'fileSize', 'createdAt'))

/** `TASK_PERMISSION_INCLUDE`: for the check before a write, never for a response. */
export const taskForPermission = (models: Models) =>
  models.Task
    .include('assignee', user => user.select(...TASK_USER_COLUMNS))
    .include('creator', user => user.select(...TASK_USER_COLUMNS))
    .include('lists', models.TaskList.fragment(withAccess(models)))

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

/** A comment as it is created, listed and announced: `COMMENT_INCLUDE` in services/comment.service.ts. */
export const commentWithAuthor = (models: Models) =>
  models.Comment
    .include('author', user => user.select('id', 'name', 'email', 'image', 'isAIAgent'))
    .include('secureFiles', files => files.select('id', 'originalName', 'mimeType', 'fileSize', 'createdAt'))

/** A comment as an edit answers it: the author without `isAIAgent`, which that response never had. */
export const commentEdited = (models: Models) =>
  models.Comment
    .include('author', user => user.select('id', 'name', 'email', 'image'))
    .include('secureFiles', files => files.select('id', 'originalName', 'mimeType', 'fileSize', 'createdAt'))

/** A task for a comment on it: who may, who hears of it, which agent it wakes. Never for a response. */
const withCommentContext = (tasks: Models['Task']) =>
  tasks
    .select('id', 'identifier', 'title', 'creatorId', 'assigneeId')
    .include('assignee', user => user.select('id', 'email', 'name', 'isAIAgent', 'aiAgentType'))
    .include('lists', lists => lists
      .select('id', 'name', 'ownerId', 'privacy', 'publicListType', 'githubRepositoryId', 'aiAgentConfiguredBy')
      .include('listMembers', members => members.select('userId', 'role'))
      // `TASK_ACCESS_PROJECT` in services/task-access.ts.
      .include('project', project => project
        .select('ownerId', 'githubInstallationId')
        .include('members', members => members.select('userId', 'role'))))

export const taskForComment = (models: Models) => withCommentContext(models.Task)

/** Who wrote a comment and the task it is on, for the check before it is edited or deleted. */
export const commentForPermission = (models: Models) =>
  models.Comment.select('id', 'authorId').include('task', models.Task.fragment(withCommentContext))

/** One comment as `GET /api/v1/comments/:id` answers it, with the task to check and then leave out. */
export const commentAlone = (models: Models) =>
  models.Comment
    .include('author', user => user.select('id', 'name', 'email', 'image'))
    .include('secureFiles')
    .include('task', models.Task.fragment(withCommentContext))

export type CommentWithAuthor = CollectionRowOf<ReturnType<typeof commentWithAuthor>>
export type CommentEdited = CollectionRowOf<ReturnType<typeof commentEdited>>

export type TaskFull = CollectionRowOf<ReturnType<typeof taskFull>>
export type TaskCreated = CollectionRowOf<ReturnType<typeof taskCreated>>
export type TaskBeforeUpdate = CollectionRowOf<ReturnType<typeof taskBeforeUpdate>>
export type ListWithAccess = CollectionRowOf<ReturnType<typeof listWithAccess>>
