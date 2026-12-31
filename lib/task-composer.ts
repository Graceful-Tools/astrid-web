/**
 * The add-task composer's context (ADEV-946). A surface hands the composer a context, `where it
 * is`, and the composer decides the rest. What it shows and does there (the gate, placement,
 * placeholder, defaults, option rows and what follows a create) is astrid-core's `composer`
 * rule, asked through lib/composer-core.ts (ADEV-950); this file keeps only what the rule cannot
 * know: who the picker can offer.
 */
import type { TaskList, User } from '@/types/task'
import type { ProjectBoardColumn } from '@/lib/project-status'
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

/**
 * The person core's new-task defaults name (`quickAddDefaults`' `assigneeId`), as the bar draws
 * them. Core answers an id; the face comes from whoever the client already holds.
 */
export function composerAssigneeFor(
  assigneeId: string | null | undefined,
  list: TaskList | undefined,
  currentUser: User | null | undefined,
  users: User[],
): User | null {
  if (!assigneeId) return null
  if (list?.defaultAssignee?.id === assigneeId) return list.defaultAssignee
  const known = [currentUser, ...users, ...(list?.members ?? []), ...(list?.admins ?? []), list?.owner]
  return known.find((person): person is User => person?.id === assigneeId) ?? null
}

/**
 * Who a card can be assigned to from this composer: the members of the list it joins, or of
 * every list the person holds when it joins none (My Tasks). Members whose user was not loaded
 * (id only) are left out; the picker fetches the rest.
 */
export function composerMembers(lists: TaskList[], listId: string | undefined): User[] {
  const byId = new Map<string, User>()
  for (const list of listId ? lists.filter(candidate => candidate.id === listId) : lists) {
    for (const member of getAllListMembers(list)) {
      // A project's person may come without their address (ADEV-1598), but with their name.
      if (!(member.email || member.name) || byId.has(member.id)) continue
      byId.set(member.id, { id: member.id, name: member.name, email: member.email, image: member.image } as User)
    }
  }
  return Array.from(byId.values())
}
