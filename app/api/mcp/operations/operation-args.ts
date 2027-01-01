/**
 * The arguments each /api/mcp/operations operation takes (ADEV-1650).
 *
 * They reach queries, so each is held to its type before a handler sees it. A
 * required id must be present too: Prisma drops a filter whose value is
 * `undefined`, so a missing id would match every row.
 *
 * Only what is listed here reaches a handler, except in `listUpdate`.
 */

import { z } from 'zod'

const id = z.string().refine(value => value.trim() !== '', 'must not be empty')
const text = z.string()
const optionalText = z.string().nullish()
/** For a value its handler or service checks further. Never an object, which a query would read as an operator. */
const scalar = z.union([z.string(), z.number(), z.boolean()]).nullish()
/** Stored or normalised as JSON, and never part of a filter. */
const json = z.unknown().optional()
/** GET sends its flat values as strings. */
const prNumber = z.union([z.number(), z.string().regex(/^\d+$/)])

const task = {
  description: scalar,
  priority: scalar,
  completed: scalar,
  dueDateTime: scalar,
  assigneeId: optionalText,
  statusRole: optionalText,
  keepAssignee: scalar,
  waitOnTaskId: optionalText,
}

/** Every field of `CreateTaskInput` (services/task.service.ts) but `listIds`, which the route sets. */
const createTaskBody = z.object({
  ...task,
  title: scalar,
  when: scalar,
  isAllDay: scalar,
  isPrivate: scalar,
  repeating: scalar,
  customRepeatingData: json,
  repeatFrom: scalar,
  reminderTime: scalar,
  reminderType: scalar,
  clientRequestId: optionalText,
  parentTaskId: optionalText,
  completedAt: scalar,
  completedSource: scalar,
  closedReason: scalar,
})

const updateTaskBody = z.object({ ...task, taskId: id, title: scalar, closedReason: scalar })

const createListBody = z.object({
  name: scalar,
  description: scalar,
  color: scalar,
  privacy: scalar,
  imageUrl: optionalText,
})

/**
 * Keeps the keys it does not name: clients send back the whole list, and a
 * member's update is refused when it holds a key only an admin may change
 * (`isMemberListUpdate`). `updateList` reads the fields below and the view
 * filters, which are saved as text whatever they were sent as.
 */
const updateListBody = z.looseObject({
  name: scalar,
  description: scalar,
  color: scalar,
  privacy: scalar,
  isFavorite: scalar,
  isVirtual: scalar,
  virtualListType: scalar,
  manualSortOrder: json,
  defaultPriority: scalar,
  defaultDueDate: scalar,
  defaultDueTime: scalar,
  defaultIsPrivate: scalar,
  defaultRepeating: scalar,
  defaultAssigneeId: optionalText,
  aiAstridEnabled: scalar,
  preferredAiProvider: scalar,
  fallbackAiProvider: scalar,
  githubRepositoryId: optionalText,
  aiAgentsEnabled: json,
})

const reminderSettings = z.object({
  enablePushReminders: scalar,
  enableEmailReminders: scalar,
  defaultReminderTime: scalar,
  enableDailyDigest: scalar,
  dailyDigestTime: scalar,
  dailyDigestTimezone: scalar,
  quietHoursStart: scalar,
  quietHoursEnd: scalar,
  enableCalendarSync: scalar,
  calendarSyncType: scalar,
})

const operation = (shape: z.ZodRawShape = {}) => z.object({ accessToken: optionalText, ...shape })

/** A Map, so that `toString` and the like are not operations. */
export const OPERATION_ARGS: ReadonlyMap<string, z.ZodType<Record<string, any>>> = new Map([
  ['get_shared_lists', operation()],
  ['get_public_lists', operation({ limit: scalar, sortBy: optionalText })],
  ['copy_list', operation({ listId: id, includeTasks: scalar })],
  ['create_list', operation({ list: createListBody })],
  ['update_list', operation({ listId: id, listUpdate: updateListBody })],
  ['delete_list', operation({ listId: id })],

  ['get_list_tasks', operation({ listId: id, includeCompleted: scalar })],
  ['get_user_tasks', operation({ includeCompleted: scalar })],
  ['create_task', operation({ listId: optionalText, lists: z.array(text).nullish(), task: createTaskBody })],
  ['update_task', operation({ taskUpdate: updateTaskBody })],
  ['get_task_details', operation({ taskId: id })],
  ['delete_task', operation({ taskId: id })],
  ['add_task_attachment', operation({
    taskId: id,
    attachment: z.object({ name: scalar, url: scalar, type: scalar, size: scalar }),
  })],

  ['get_list_members', operation({ listId: id })],
  ['add_list_member', operation({ listId: id, email: optionalText, role: optionalText })],
  ['update_list_member', operation({ listId: id, memberId: id, role: optionalText })],
  ['remove_list_member', operation({
    listId: id, memberId: optionalText, email: optionalText, isInvitation: scalar,
  })],

  ['add_comment', operation({
    taskId: id,
    aiAgentId: optionalText,
    comment: z.object({ content: text, type: optionalText, parentCommentId: optionalText, fileId: optionalText }),
  })],
  ['get_task_comments', operation({ taskId: id })],
  ['delete_comment', operation({ commentId: id })],

  ['get_repository_file', operation({ repository: id, path: text, ref: optionalText })],
  ['list_repository_files', operation({ repository: id, path: optionalText, ref: optionalText })],
  ['create_branch', operation({ repository: id, baseBranch: text, newBranch: text })],
  ['commit_changes', operation({
    repository: id,
    branch: text,
    commitMessage: text,
    changes: z.array(z.object({ path: text, content: optionalText, mode: optionalText })),
  })],
  ['create_pull_request', operation({
    repository: id, headBranch: text, baseBranch: text, title: text, body: optionalText,
  })],
  ['merge_pull_request', operation({ repository: id, prNumber, mergeMethod: optionalText })],
  ['add_pull_request_comment', operation({ repository: id, prNumber, comment: text })],
  ['get_pull_request_comments', operation({ repository: id, prNumber })],
  ['get_repository_info', operation({ repository: id })],

  ['deploy_to_staging', operation({ repository: id, branch: text, commitSha: optionalText })],
  ['get_deployment_status', operation({ deploymentId: id })],
  ['get_deployment_logs', operation({ deploymentId: id })],
  ['get_deployment_errors', operation({ deploymentId: id })],
  ['list_deployments', operation({ repository: id, branch: optionalText, limit: scalar })],

  ['get_user_settings', operation()],
  ['update_user_settings', operation({ settings: z.object({ reminderSettings: reminderSettings.nullish() }) })],
])

/** The operation's arguments, or which one is wrong. An operation nobody described is refused. */
export function parseOperationArgs(
  name: string,
  args: unknown,
): { args: Record<string, any> } | { error: string } {
  const schema = OPERATION_ARGS.get(name)
  if (!schema) return { error: `Unknown operation: ${name}` }

  const parsed = schema.safeParse(args)
  if (parsed.success) return { args: parsed.data }
  const [issue] = parsed.error.issues
  return { error: `Invalid argument ${issue.path.join('.') || 'args'}: ${issue.message}` }
}
