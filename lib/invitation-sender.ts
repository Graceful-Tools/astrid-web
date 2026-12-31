/**
 * What somebody must be able to do to invite others to a list or a task (ADEV-1584).
 *
 * Asked when the invitation is sent, and again when it is accepted: it is the sender's grant, so it
 * lasts as long as their right to give it. Otherwise somebody about to be removed could invite a
 * second address of their own and come back through it. A project's invitations ask the same under
 * the project's lock (services/project-member.service.ts).
 */
import type { Prisma } from '@prisma/client'
import { onListWhere } from '@/lib/list-people'
import { canUserManageMembers, PROJECT_ACCESS_INCLUDE } from '@/lib/list-permissions'
import type { prisma } from '@/lib/prisma'

type Db = Prisma.TransactionClient | typeof prisma

/** Tasks this person made, is assigned, or reaches through a list they are on. */
const onTaskWhere = (userId: string): Prisma.TaskWhereInput => ({
  OR: [{ creatorId: userId }, { assigneeId: userId }, { lists: { some: onListWhere(userId) } }],
})

/** To a task: whoever is on it or on one of its lists. */
export async function mayInviteToTask(db: Db, userId: string, taskId: string): Promise<boolean> {
  return (await db.task.findFirst({ where: { id: taskId, ...onTaskWhere(userId) }, select: { id: true } })) !== null
}

/** To a list: whoever may manage its people, as everywhere else a seat is given. */
export async function mayInviteToList(db: Db, userId: string, listId: string): Promise<boolean> {
  const list = await db.taskList.findFirst({
    where: { id: listId, ...onListWhere(userId) },
    include: { listMembers: { select: { userId: true, role: true } }, ...PROJECT_ACCESS_INCLUDE },
  })
  return list !== null && canUserManageMembers({ id: userId }, list as never)
}

/** Whether the sender could still send this invitation today. One whose sender is gone cannot be. */
export async function senderMayStillInvite(
  db: Db,
  invitation: { type: string; senderId: string | null; listId: string | null; taskId: string | null },
): Promise<boolean> {
  const { type, senderId, listId, taskId } = invitation
  if (type === 'LIST_SHARING' && listId) return senderId !== null && mayInviteToList(db, senderId, listId)
  if (type === 'TASK_ASSIGNMENT' && taskId) return senderId !== null && mayInviteToTask(db, senderId, taskId)
  return true
}
