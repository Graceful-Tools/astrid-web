/**
 * Whom to leave out when offering somebody their contacts to add to a list (ADEV-1596).
 *
 * A contact that goes missing confirms that the address belongs to somebody on the list. So this
 * leaves out only people whose address the caller may see there (rule R9 of
 * docs/specs/PROJECT_MEMBERSHIP.md):
 * - not on the list: nobody, the same as for a list that does not exist;
 * - on the list: its owner and the people with a seat;
 * - in its project too: the project's people;
 * - managing its members: the pending invitations.
 */
import { LIST_PROJECT_PEOPLE, listPeopleIds, onListWhere, projectPeopleIds } from '@/lib/list-people'
import { invitationsVisibleTo } from '@/lib/lists/v1-list-shape'
import { prisma } from '@/lib/prisma'

/** The addresses to leave out of `userId`'s contacts. Empty when there is no such list for them. */
export async function contactEmailsToLeaveOut(userId: string, listId: string | null): Promise<string[]> {
  if (!listId) return []
  const list = await prisma.taskList.findFirst({
    where: { id: listId, ...onListWhere(userId) },
    select: {
      ownerId: true,
      listMembers: { select: { userId: true, role: true } },
      project: LIST_PROJECT_PEOPLE,
      listInvites: { select: { email: true } },
    },
  })
  if (!list) return []

  const inProject = projectPeopleIds(list.project).includes(userId)
  const people = await prisma.user.findMany({
    where: { id: { in: listPeopleIds(inProject ? list : { ...list, project: null }) } },
    select: { email: true },
  })
  return [...people, ...invitationsVisibleTo(list, userId)].map(({ email }) => email)
}
