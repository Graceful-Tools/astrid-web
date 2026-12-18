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
  const scope = listId ? lists.filter(list => list.id === listId) : lists
  const byId = new Map<string, User>()
  for (const list of scope) {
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
  const me = { id: user.id }

  if (surface === 'list') {
    if (list.publicListType === 'collaborative' || canUserManageList(me, list as never)) return 'compose'
    return isViewingFromFeatured || list.privacy === 'PUBLIC' ? 'copy' : 'compose'
  }
  return canUserEditTasks(me, list as never) ? 'compose' : 'none'
}
