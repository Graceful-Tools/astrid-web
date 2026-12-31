/**
 * The lists somebody is on only because they are in the project (ADEV-1580), for the data export.
 * A list they own or have a seat on is exported from that already.
 */

import { prisma } from '@/lib/prisma'
import { LIST_PROJECT_PEOPLE } from '@/lib/list-people'
import { getUserRoleInList } from '@/lib/list-permissions'

export async function listsReachedThroughProjects(userId: string) {
  const lists = await prisma.taskList.findMany({
    where: {
      ownerId: { not: userId },
      listMembers: { none: { userId } },
      OR: [{ project: { ownerId: userId } }, { project: { members: { some: { userId } } } }],
    },
    select: { id: true, name: true, ownerId: true, project: LIST_PROJECT_PEOPLE },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  return lists.map(({ project, ...list }) => ({
    list,
    role: getUserRoleInList({ id: userId }, { ...list, project } as never) ?? 'member',
    // They never joined this list by itself.
    joinedAt: null,
  }))
}
