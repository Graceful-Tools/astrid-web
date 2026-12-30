/**
 * Copying one task into several lists at once — the batch-copy form.
 *
 * Shared by `POST /api/tasks/copy` and `POST /api/v1/tasks/copy`, which were
 * line-for-line the same four steps: check read access to the source task,
 * check write access to every target list, resolve the assignee from the first
 * target list's default, create the copy.
 *
 * Verified equivalent before extraction (task e0613ae5). Each route keeps its
 * own auth and response shape — legacy returns the bare task, v1 wraps it in
 * `{ task, meta }` — so only the flow moves.
 *
 * Distinct from lib/task-copy-flow.ts, which is the single-target form: that
 * one copies via copy-utils (carrying comments). Both create through
 * services/task-bulk-create (AWTD-1124), so both get the identifier,
 * reminders, manual sort and live event a create implies.
 */

import { prisma } from '@/lib/prisma'
import { getUserInstallationIds } from '@/lib/public-list-org-access'
import { canSeePublicList } from '@/lib/public-list-org-scope'
import { LIST_ADD_SELECT, listRefusingTask } from '@/lib/list-add-permission'
import { userCanAccessTask } from '@/services/task.service'
import { TASK_ACCESS_PROJECT } from '@/services/task-access'
import { authorizeNewTaskAssignee, defaultAssigneeFor } from '@/services/assignee-authorization'
import { createTasksInBulk } from '@/services/task-bulk-create'

export type BatchCopyResult =
  | { ok: true; task: Record<string, unknown> }
  | { ok: false; status: 400 | 403 | 404 | 422 | 503; error: string; code?: string }

/**
 * Whether a user may copy a task they hold: the source-side rule for every copy, single or batch.
 * The single-task copy checked only its destination until AWTD-1530 (Copilot on #668).
 *
 * A task on a public list is copyable by anyone, unless the task itself is marked private.
 * Otherwise the shared access rule applies — services/task.service.ts (task 017a569a, slice 3).
 *
 * The public-list bypass stays HERE rather than becoming a flag on the predicate, which is the
 * shape slice 1 argued for: a flag would let a caller widen a write to public readers by passing
 * the wrong argument. The copy decides whether public access applies; the predicate only answers
 * the membership question.
 *
 * A read-only seat on a private list may not copy from it: copying takes the same role as
 * working on the task (decided in ADEV-1525).
 *
 * userCanAccessTask also throws if `lists` was fetched without listMembers — the regression this
 * file's header records (task 73733c3d).
 */
export function userCanCopyTask(
  task: Parameters<typeof userCanAccessTask>[0] & { isPrivate: boolean },
  userId: string,
  installationIds: number[],
): boolean {
  // A public list inside an organization is public to that organization only (ADEV-1256);
  // the lists must carry TASK_ACCESS_PROJECT.
  const lists = (task.lists ?? []) as Array<{
    privacy?: string
    project?: { githubInstallationId?: number | null } | null
  }>
  const isPublic =
    lists.some(list => list.privacy === 'PUBLIC' && canSeePublicList(list, installationIds)) &&
    !task.isPrivate
  return isPublic || userCanAccessTask(task, userId)
}

export async function batchCopyTask(args: {
  userId: string
  taskId?: string
  targetListIds?: string[]
  assigneeId?: string | null
  assigneeProvided: boolean
}): Promise<BatchCopyResult> {
  const { userId, taskId, targetListIds, assigneeId, assigneeProvided } = args

  if (!taskId || !targetListIds?.length) {
    return { ok: false, status: 400, error: 'Task ID and target list IDs are required' }
  }

  // listMembers is not optional detail here: hasExplicitListRole below resolves
  // membership from this relation, and `lists: true` returns bare TaskList rows
  // without it. With the relation missing, only `ownerId` could ever match, so
  // a member of the list was told they had no access to a task they could see
  // in the UI. (Task 73733c3d.)
  const originalTask = await prisma.task.findUnique({
    where: { id: taskId },
    include: { lists: { include: { listMembers: true, project: TASK_ACCESS_PROJECT } } },
  })

  if (!originalTask) {
    return { ok: false, status: 404, error: 'Task not found' }
  }

  if (!userCanCopyTask(originalTask, userId, await getUserInstallationIds(userId))) {
    return { ok: false, status: 403, error: 'Forbidden' }
  }

  // Every target must be one the caller can add tasks to, by the same rule a
  // create asks (ADEV-1515). Unlike the single-target copy, being a
  // collaborative public list is NOT enough here — this form has always
  // required a role.
  const targetLists = await prisma.taskList.findMany({
    where: { id: { in: targetListIds } },
    select: { ...LIST_ADD_SELECT, defaultAssigneeId: true },
  })

  if (
    targetLists.length !== targetListIds.length ||
    listRefusingTask(targetLists, userId, { requireRole: true })
  ) {
    return { ok: false, status: 403, error: 'Access denied to one or more target lists' }
  }

  const requested = assigneeProvided ? assigneeId ?? null : undefined
  const finalAssigneeId = await defaultAssigneeFor(
    resolveAssignee({ userId, assigneeId, assigneeProvided, firstList: targetLists[0] }),
    { requested, actorId: userId, targetListIds },
  )

  // The create path's assignee gate (AWTD-891). This accepted a caller-supplied
  // assignee unchecked — AI agents included, billed to the list's configured
  // user. A list's own default is the owner's consent and is not re-asked.
  const assigneeAllowed = await authorizeNewTaskAssignee({
    requested,
    resolved: finalAssigneeId,
    actorId: userId,
    targetListIds,
    requireListMembership: false,
  })
  if (!assigneeAllowed.ok) {
    return {
      ok: false,
      status: assigneeAllowed.status,
      error: assigneeAllowed.error,
      ...('code' in assigneeAllowed ? { code: assigneeAllowed.code } : {}),
    }
  }

  // Through the bulk create path (AWTD-1124): identifier, reminders, manual
  // sort and the live event to the target lists' members, which this skipped.
  const { tasks, rejected } = await createTasksInBulk({
    actorId: userId,
    tasks: [{
      data: {
        title: originalTask.title,
        description: originalTask.description,
        priority: originalTask.priority,
        repeating: originalTask.repeating,
        isPrivate: originalTask.isPrivate,
        dueDateTime: originalTask.dueDateTime,
        isAllDay: originalTask.isAllDay,
        assigneeId: finalAssigneeId,
        originalTaskId: originalTask.id,
        sourceListId: originalTask.lists[0]?.id,
      },
      listIds: targetListIds,
    }],
  })
  if (!tasks[0]) {
    return { ok: false, status: 403, error: rejected?.[0]?.error ?? 'Task could not be copied' }
  }

  return { ok: true, task: tasks[0] as unknown as Record<string, unknown> }
}

/**
 * The list's `defaultAssigneeId` is a three-way setting, not a plain user id:
 * `null` means "whoever created the task", the literal `"unassigned"` means
 * nobody, and anything else is a user id. An explicit assigneeId in the request
 * overrides all of it — including an explicit `null`, which is why the caller
 * passes `assigneeProvided` rather than letting us test for null here.
 */
function resolveAssignee(args: {
  userId: string
  assigneeId?: string | null
  assigneeProvided: boolean
  firstList?: { defaultAssigneeId: string | null }
}): string | null {
  const { userId, assigneeId, assigneeProvided, firstList } = args

  if (assigneeProvided) return assigneeId ?? null
  if (!firstList) return userId

  if (firstList.defaultAssigneeId === undefined) return null
  if (firstList.defaultAssigneeId === null) return userId
  if (firstList.defaultAssigneeId === 'unassigned') return null
  return firstList.defaultAssigneeId
}
