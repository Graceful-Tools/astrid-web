import { prisma } from '@/lib/prisma'
import { assigneeIdsOf } from '@/lib/task-assignees'
import { findNotConnectedAgentAssignees } from '@/lib/ai/assignable-agents'

/**
 * The first agent this update would newly assign that has no connection
 * (ADEV-414). Agents the task already has are left alone, so a revoked
 * connection never blocks other edits.
 */
export async function findNewNotConnectedAssignee(
  userId: string,
  taskId: string,
  body: { assigneeId?: unknown; assigneeIds?: unknown },
): Promise<{ id: string; name: string | null; email: string } | undefined> {
  const requested = [
    ...(typeof body.assigneeId === 'string' && body.assigneeId ? [body.assigneeId] : []),
    ...(Array.isArray(body.assigneeIds) ? body.assigneeIds.filter((id): id is string => typeof id === 'string') : []),
  ]
  if (requested.length === 0) return undefined
  const current = await prisma.task.findUnique({
    where: { id: taskId },
    select: { assigneeId: true, assigneeIds: true },
  })
  const already = new Set(current ? assigneeIdsOf(current) : [])
  const newIds = [...new Set(requested)].filter((id) => !already.has(id))
  const [unconnected] = await findNotConnectedAgentAssignees(userId, newIds)
  return unconnected
}
