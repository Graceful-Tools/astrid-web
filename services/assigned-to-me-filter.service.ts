/**
 * The "Assigned to Me" saved filter: what agents and other people gave somebody (ADEV-1743).
 *
 * A person gets it once, the first time they turn on an agent, whichever way and whichever app.
 * Every write that turns one on calls `giveAssignedToMeFilter` with the person who did it. The
 * account remembers, so turning on another agent never brings back a filter they deleted.
 */
import { createDefaultList } from '@/lib/default-lists'
import { broadcastListEvent, V1_LIST_READ_INCLUDE } from '@/lib/lists/v1-list-shape'
import { createLogger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { prisma8Transaction } from '@/lib/prisma8-transaction'
import { RedisCache } from '@/lib/redis'

const log = createLogger('services.assigned-to-me-filter')

/** Best-effort: the agent IS on, so nothing here may tell the caller it failed. */
export async function giveAssignedToMeFilter(userId: string): Promise<void> {
  try {
    const given = await prisma8Transaction(async tx => {
      // The claim and the filter commit together: two agents at once make one, and a failure none.
      const count = await tx.orm.public.User
        .where({ id: userId, isAIAgent: false, assignedToMeFilterAt: null })
        .updateAndCount({ assignedToMeFilterAt: new Date() })
      return count === 1 ? createDefaultList(userId, 'assigned-to-me', tx) : null
    })
    if (!given) return

    await RedisCache.invalidate.userListsAllVersions(userId)
    // Their own app asked about an agent, not a list, so unlike other creates they are told.
    const list = await prisma.taskList.findUniqueOrThrow({ where: { id: given.id }, include: V1_LIST_READ_INCLUDE })
    await broadcastListEvent({
      listId: given.id, recipients: [userId], type: 'list_created', data: { ...list, isFavorite: true },
    })
  } catch (err) {
    log.error({ err, userId }, 'Failed to give the Assigned to Me filter')
  }
}

/** Does this person use agents: one of their own, or one on a list or project they own? */
export async function usesAgents(userId: string): Promise<boolean> {
  const user = await prisma.user.findFirst({
    where: {
      id: userId,
      OR: [
        { assignedToMeFilterAt: { not: null } },
        { personalAgents: { some: {} } },
        { ownedLists: { some: { listMembers: { some: { user: { isAIAgent: true } } } } } },
        { ownedProjects: { some: { members: { some: { user: { isAIAgent: true } } } } } },
      ],
    },
    select: { id: true },
  })
  return user !== null
}
