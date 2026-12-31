/**
 * Copying a task into a list — the whole flow, with no route around it.
 *
 * Shared by `POST /api/tasks/:id/copy` and its v1 twin, which were two
 * independent copies of the same steps: validate the target list, copy,
 * invalidate the original creator's stats, refetch with relations. The live
 * event comes from the create path itself since AWTD-1124.
 *
 * Verified equivalent before extraction (task e0613ae5) — the audit of all 28
 * duplicated pairs found no behavioural difference in this one, which is what
 * makes collapsing it mechanical rather than risky.
 *
 * Each route keeps its own auth and its own response shape; only the flow moves.
 */

import { prisma } from '@/lib/prisma'
import { copyTask } from '@/lib/copy-utils'
import { LIST_ADD_SELECT, listRefusingTask } from '@/lib/list-add-permission'
import { userCanCopyTask } from '@/lib/task-batch-copy'
import { nameTaskAgents } from '@/lib/custom-agents/agent-names'
import { createLogger } from '@/lib/logger'
import { getUserInstallationIds } from '@/lib/public-list-org-access'
import { TASK_ACCESS_PROJECT } from '@/services/task-access'
import { safeUserSelect } from '@/lib/user-select'

const log = createLogger('task-copy-flow')

export type CopyTaskFlowResult =
  | { ok: true; task: Record<string, unknown> }
  | { ok: false; status: 400 | 403 | 404; error: string }

export async function copyTaskForUser(args: {
  taskId: string
  userId: string
  targetListId?: string
  preserveDueDate?: boolean
  preserveAssignee?: boolean
  includeComments?: boolean
}): Promise<CopyTaskFlowResult> {
  const {
    taskId,
    userId,
    targetListId,
    preserveDueDate = false,
    preserveAssignee = false,
    includeComments = false,
  } = args

  // SECURITY: the caller must be able to read the source (AWTD-1530). Copying carries its title,
  // description, comments and their files into a task the caller owns.
  const source = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      creatorId: true,
      assigneeId: true,
      isPrivate: true,
      lists: { include: { listMembers: true, project: TASK_ACCESS_PROJECT } },
    },
  })
  if (!source) return { ok: false, status: 404, error: 'Task not found' }
  if (!userCanCopyTask(source, userId, await getUserInstallationIds(userId))) return { ok: false, status: 403, error: 'Forbidden' }

  // SECURITY: the caller must be able to add tasks to the destination, by the
  // same rule a create asks (ADEV-1515). A missing list gets the same 403.
  if (targetListId) {
    const targetList = await prisma.taskList.findUnique({
      where: { id: targetListId },
      select: LIST_ADD_SELECT,
    })

    if (!targetList || listRefusingTask([targetList], userId)) {
      return {
        ok: false,
        status: 403,
        error: "You don't have permission to copy tasks to this list",
      }
    }
  }

  const result = await copyTask(taskId, {
    newOwnerId: userId,
    targetListId,
    preserveDueDate,
    preserveAssignee,
    includeComments,
  })

  if (!result.success) {
    return { ok: false, status: 400, error: result.error || 'Failed to copy task' }
  }

  // The original creator's "inspired tasks" count just changed. Best-effort:
  // the copy already happened, and failing here would report an error for work
  // that succeeded.
  if (result.copiedTask?.originalTaskId) {
    try {
      const originalTask = await prisma.task.findUnique({
        where: { id: result.copiedTask.originalTaskId },
        select: { creatorId: true },
      })
      if (originalTask?.creatorId) {
        const { invalidateUserStats } = await import('@/lib/user-stats')
        await invalidateUserStats(originalTask.creatorId)
      }
    } catch (statsError) {
      log.error({ err: statsError }, "Failed to invalidate original creator's stats")
    }
  }

  // Refetch with relations for the response and the broadcast. Falls back to
  // the bare copied task rather than failing — the caller asked for a copy and
  // got one.
  let copiedTaskWithRelations: Record<string, unknown> | null = null
  if (result.copiedTask) {
    try {
      copiedTaskWithRelations = await prisma.task.findUnique({
        where: { id: result.copiedTask.id },
        include: {
          assignee: { select: safeUserSelect },
          creator: { select: safeUserSelect },
          lists: true,
          comments: { include: { author: { select: safeUserSelect } } },
          attachments: true,
        },
      }) as Record<string, unknown> | null
    } catch (fetchError) {
      log.error({ err: fetchError }, 'Failed to fetch complete task data')
    }
    if (!copiedTaskWithRelations) {
      copiedTaskWithRelations = result.copiedTask as unknown as Record<string, unknown>
    }
  }

  // No broadcast here: copyTask creates through services/task-bulk-create,
  // which sends task_created to the target list's members (AWTD-1124). A send
  // here as well would deliver every copy twice.

  const [task] = await nameTaskAgents([copiedTaskWithRelations ?? {}])
  return { ok: true, task }
}
