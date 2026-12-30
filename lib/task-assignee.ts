import { prisma } from '@/lib/prisma'
import { onListWhere } from '@/lib/list-people'

/**
 * Whether `assigneeId` may be assigned a task belonging to `listIds` — i.e. is
 * on at least one of those lists, by a seat or through its project (ADEV-1580).
 * Without this check the task create/update endpoints accepted an arbitrary
 * userId as assignee, granting that user task access + notifications
 * (unsolicited task planting).
 *
 * Self-assignment (assignee === the acting user) is always allowed by the
 * callers and does not need this query.
 */
export async function assigneeCanBeAssigned(assigneeId: string, listIds: string[]): Promise<boolean> {
  if (listIds.length === 0) return false
  const count = await prisma.taskList.count({
    where: { id: { in: listIds }, ...onListWhere(assigneeId) },
  })
  return count > 0
}
