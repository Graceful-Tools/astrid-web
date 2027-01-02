/**
 * The lists somebody is on only because they are in the project (ADEV-1580), for the data export.
 * A list they own or have a seat on is exported from that already.
 */

import { getUserRoleInList } from '@/lib/list-permissions'
import { getPrisma8 } from '@/lib/prisma8'

export async function listsReachedThroughProjects(userId: string) {
  const db = await getPrisma8()
  const { or } = await import('@prisma/orm-postgres/orm-client')
  const lists = await db.orm.public.TaskList
    .where(list => list.ownerId.neq(userId))
    .where(list => list.listMembers.none({ userId }))
    .where(list => list.project.some(project => or(project.ownerId.eq(userId), project.members.some({ userId }))))
    .select('id', 'name', 'ownerId')
    .include('project', project => project
      .select('ownerId')
      .include('members', members => members.select('userId', 'role')))
    .orderBy([list => list.createdAt.asc(), list => list.id.asc()])
    .all()
  return lists.map(({ project, ...list }) => ({
    list,
    role: getUserRoleInList({ id: userId }, { ...list, project } as never) ?? 'member',
    // They never joined this list by itself.
    joinedAt: null,
  }))
}
