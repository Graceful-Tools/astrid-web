/**
 * The add-task composer's rules (ADEV-946). A surface hands the composer a context, `where it is`,
 * and the composer decides the rest. Shaped to match the core rule "astrid-core: one composer
 * model", so adopting it later is a swap of this file's functions, not of the callers.
 */
import type { TaskList, User } from '@/types/task'
import type { ProjectBoardColumn } from '@/lib/project-status'
import { canUserEditTasks, canUserManageList } from '@/lib/list-permissions'
import { getAllListMembers } from '@/lib/list-member-utils'

export type ComposerSurface = 'list' | 'boardColumn' | 'project' | 'projectBoardColumn'

/** Where the composer is. Never members, gates or key handlers: the composer works those out. */
export interface TaskComposerContext {
  surface: ComposerSurface
  /** The list a new task joins (a project surface: the list its List row picked). */
  listId?: string
  projectId?: string
  /** A board column: the card joins its status (a role, never a list id). */
  column?: ProjectBoardColumn
}

export type ComposerAccess = 'compose' | 'copy' | 'none'

/**
 * Who a card can be assigned to from this composer: the members of the list it joins, or of
 * every list the person holds when it joins none (My Tasks). Members whose user was not loaded
 * (id only) are left out; the picker fetches the rest.
 */
export function composerMembers(lists: TaskList[], listId: string | undefined): User[] {
  const byId = new Map<string, User>()
  for (const list of listId ? lists.filter(candidate => candidate.id === listId) : lists) {
    for (const member of getAllListMembers(list)) {
      if (!member.email || byId.has(member.id)) continue
      byId.set(member.id, { id: member.id, name: member.name, email: member.email, image: member.image } as User)
    }
  }
  return Array.from(byId.values())
}

/**
 * May this person add a task here, or only copy the list?
 *
 * The list surface keeps its rule: owners, admins and collaborative lists add; any other public
 * list (or a featured one) offers Copy List; everything else adds. A board or project surface
 * asks the core whether the person may edit tasks on the list the card would join, and offers
 * nothing when not (before ADEV-946 those surfaces had no gate). An unknown list (My Tasks, a
 * view not loaded) is not refused: the server is the authority.
 */
export function composerAccess(input: {
  surface: ComposerSurface
  list: TaskList | undefined
  user: Pick<User, 'id'> | undefined | null
  isViewingFromFeatured?: boolean
}): ComposerAccess {
  const { surface, list, user, isViewingFromFeatured } = input
  // No list, or no signed-in person yet (the session is still loading), is not a refusal.
  if (!list || !user?.id) return 'compose'

  if (surface === 'list') {
    const adds = list.publicListType === 'collaborative' || canUserManageList(user, list as never)
    return !adds && (isViewingFromFeatured || list.privacy === 'PUBLIC') ? 'copy' : 'compose'
  }
  return canUserEditTasks(user, list as never) ? 'compose' : 'none'
}

/**
 * What the add-task bar SHOWS before anything is typed: the list's default priority and
 * assignee, so the checkbox on the left matches what a create will send. The write side is
 * `applyTaskDefaultsWithPriority` (lib/task-defaults-priority.ts, which pulls in date parsing, so
 * the bar's first load must not import it); the bar always sends these two explicitly, so the
 * write never second-guesses what the bar displayed.
 */
export function composerDefaultsForDisplay(
  list: TaskList | undefined,
  currentUser: User | undefined | null,
  users: User[],
  selectedListId?: string,
): { priority: number; assignee: User | null } {
  // "My Tasks" defaults the assignee to the person looking at it.
  if (selectedListId === 'my-tasks') return { priority: 0, assignee: currentUser ?? null }
  if (!list) return { priority: 0, assignee: null }

  const id = list.defaultAssigneeId
  const assignee = list.defaultAssignee
    ?? (id && [currentUser, ...users, ...(list.members ?? []), ...(list.admins ?? []), list.owner].find(u => u?.id === id))
  return { priority: list.defaultPriority || 0, assignee: assignee || null }
}
