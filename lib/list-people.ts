/**
 * Who is on a list: its owner, the people with a seat of their own, and, when the list is in a
 * project, that project's owner and members (docs/specs/PROJECT_MEMBERSHIP.md, ADEV-1580).
 *
 * The one answer for both ways the server asks:
 * - "who hears about this?": {@link listPeopleIds} and {@link taskPeopleIds}, over a loaded list;
 * - "which lists is this person on?": {@link onListWhere}, as a Prisma `where`.
 *
 * What somebody may DO on a list is astrid-core's question (lib/list-permissions.ts), not this one.
 *
 * It never reads the project's OTHER lists. Somebody on one list of a project is on that list only:
 * they must not hear about a sibling list, nor be named on it. So this is narrower than
 * `listVisibilityWhere`, which also opens public lists, shared labels and a board's status lists.
 *
 * No Prisma import: lib/list-member-utils.ts, which client bundles load, uses it. The version that
 * reads the database is lib/list-people-read.ts.
 */

/** A list's `project`, as {@link listPeopleIds} and the permission rule read it. */
export const LIST_PROJECT_PEOPLE = {
  select: { ownerId: true, members: { select: { userId: true, role: true } } },
} as const

/** The part of a list {@link listPeopleIds} reads. Spread it into a `select`. */
export const LIST_PEOPLE_SELECT = {
  ownerId: true,
  listMembers: { select: { userId: true } },
  project: LIST_PROJECT_PEOPLE,
} as const

export interface ProjectWithPeople {
  ownerId?: string | null
  members?: Array<{ userId?: string | null }> | null
}

export interface ListWithPeople {
  ownerId?: string | null
  owner?: { id: string } | null
  listMembers?: Array<{ userId?: string | null; user?: { id: string } | null }> | null
  /**
   * Required, so a query that forgets the project fails to compile instead of quietly leaving its
   * people out. `null` is a list in no project.
   */
  project: ProjectWithPeople | null
}

export interface TaskWithPeople {
  creatorId?: string | null
  assigneeId?: string | null
  lists?: ReadonlyArray<ListWithPeople> | null
}

function distinct(ids: Array<string | null | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0))]
}

/** The project's own people: its owner and its members. */
export function projectPeopleIds(project: ProjectWithPeople | null | undefined): string[] {
  return distinct([project?.ownerId, ...(project?.members ?? []).map(member => member.userId)])
}

/** Everyone on the list, once each: owner, seats, then the project's people. */
export function listPeopleIds(list: ListWithPeople): string[] {
  return distinct([
    list.ownerId,
    list.owner?.id,
    ...(list.listMembers ?? []).map(member => member.userId ?? member.user?.id),
    ...projectPeopleIds(list.project),
  ])
}

/** Everyone a task concerns: its creator, its assignee, and everyone on each of its lists. */
export function taskPeopleIds(task: TaskWithPeople): string[] {
  return distinct([task.creatorId, task.assigneeId, ...(task.lists ?? []).flatMap(listPeopleIds)])
}

/** The `where` for "lists this person is on". Reading and writing rules may ask more on top. */
export function onListWhere(userId: string) {
  return {
    OR: [
      { ownerId: userId },
      { listMembers: { some: { userId } } },
      { project: { ownerId: userId } },
      { project: { members: { some: { userId } } } },
    ],
  }
}
