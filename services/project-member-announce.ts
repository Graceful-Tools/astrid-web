/**
 * What follows a change to who is in a project (ADEV-1581): caches, live events, and the deletion
 * records a device that was offline reads later.
 *
 * Three audiences, each told only what it may know (docs/specs/PROJECT_MEMBERSHIP.md, R9):
 *
 * - **the project's people**, once, about the project and its lists;
 * - **the person themselves**, also once per list that appears or disappears for them, as a list
 *   seat does it today, so an app that knows nothing about projects still follows;
 * - **each list's owner and own people**, about their own list alone. The event names the list, the
 *   person's id and the role: never another list, the project's name, or an email address. Their
 *   app reads the roster again.
 *
 * Best-effort throughout: the change is committed, so nothing here may report it as failed.
 */
import { recordDeletion } from '@/lib/deletion-log'
import { invalidateMemberCaches } from '@/lib/list-member-operations'
import { hasExplicitListRole } from '@/lib/list-permissions'
import { broadcastListEvent } from '@/lib/lists/v1-list-shape'
import { createLogger } from '@/lib/logger'
import type { ProjectList, ProjectPeopleRows } from '@/lib/project-lists'
import { broadcastToUsers } from '@/lib/sse-utils'
import type { SseEventType } from '@/lib/sse-event-types'
import type { MemberActor } from '@/services/list-member.service'

const log = createLogger('services.project-member-announce')

const actorLabel = (actor: MemberActor) => actor.name || actor.email || 'Someone'

const peopleOf = (project: ProjectPeopleRows | null | undefined): string[] =>
  project ? [...new Set([project.ownerId, ...project.members.map(member => member.userId)])] : []

/** The list's owner and everybody with a seat of their own on it. */
export const ownPeople = ({ ownerId, listMembers: seats }: ProjectList): string[] =>
  [...new Set([ownerId, ...seats.map(seat => seat.userId)])]

async function quietly(what: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run()
  } catch (err) {
    log.error({ err }, `Failed to announce ${what}`)
  }
}

/** Lists that appeared for somebody: their apps load them. */
async function announceListsGained(personId: string, lists: ProjectList[], role: string, actor: MemberActor) {
  for (const list of lists) {
    await quietly('a list gained through a project', () => broadcastListEvent({
      listId: list.id,
      recipients: [personId],
      type: 'list_member_added',
      data: {
        listId: list.id, listName: list.name, listColor: list.color ?? null, inviterName: actorLabel(actor),
        newMemberId: personId, memberId: personId, role, member: { id: personId, role }, viaProject: true,
      },
    }))
  }
}

/** Lists that disappeared for somebody: now if they are online, at their next sync if they are not. */
async function announceListsLost(personId: string, lists: ProjectList[], actor: MemberActor) {
  for (const list of lists) {
    await recordDeletion('list', list.id, [personId])
    await quietly('a list lost with a project', () => broadcastToUsers([personId], {
      type: 'list_member_removed',
      timestamp: new Date().toISOString(),
      data: {
        listId: list.id, listName: list.name, listColor: list.color ?? null, removedBy: actorLabel(actor),
        removedMemberId: personId, memberId: personId, userId: personId, viaProject: true,
      },
    }))
  }
}

/**
 * Somebody joined, left or changed role. `project` is its people AFTER the change; `gained` and
 * `lost` are the lists that appeared or disappeared for the person.
 */
export async function announceProjectPeopleChange(args: {
  type: Extract<SseEventType, `project_member_${string}`>
  projectId: string
  project: ProjectPeopleRows
  lists: ProjectList[]
  personId: string
  role: string | null
  gained?: ProjectList[]
  lost?: ProjectList[]
  actor: MemberActor
}): Promise<void> {
  const { type, projectId, project, lists, personId, role, actor } = args
  const inProject = [...new Set([...peopleOf(project), personId])]
  await invalidateMemberCaches([...new Set([...inProject, ...lists.flatMap(ownPeople)])])

  if (args.lost?.length) await announceListsLost(personId, args.lost, actor)
  if (args.gained?.length) await announceListsGained(personId, args.gained, role === 'admin' ? 'admin' : 'member', actor)

  const timestamp = new Date().toISOString()
  // Somebody who left is told which project, and nothing about what is in it now.
  const stay = inProject.filter(id => id !== personId || role !== null)
  await quietly('a project change to its people', () =>
    broadcastToUsers(stay, { type, timestamp, data: { projectId, listIds: lists.map(list => list.id), userId: personId, role } }))
  if (role === null) {
    await quietly('leaving a project', () =>
      broadcastToUsers([personId], { type, timestamp, data: { projectId, listIds: [], userId: personId, role } }))
  }
  const told = new Set(inProject)
  for (const list of lists) {
    const guests = ownPeople(list).filter(id => !told.has(id))
    if (guests.length === 0) continue
    await quietly('a project change to one list', () =>
      broadcastToUsers(guests, { type, timestamp, data: { projectId, listId: list.id, userId: personId, role } }))
  }
}

/**
 * A list changed project, or lost it: tell exactly the people whose access changed. `from` and `to`
 * are the two projects' people. Being able to browse a public list is not access of one's own, so
 * somebody left with only that has lost it, as when a list seat is removed (ADEV-902).
 */
export async function announceProjectAccessChange(args: {
  list: ProjectList
  from: ProjectPeopleRows | null
  to: ProjectPeopleRows | null
  actor: MemberActor
}): Promise<void> {
  const { list, from, to, actor } = args
  const has = (personId: string, project: ProjectPeopleRows | null) =>
    hasExplicitListRole({ id: personId }, { ...list, project } as never)
  const affected = [...new Set([...peopleOf(from), ...peopleOf(to)])]
  await invalidateMemberCaches(affected)
  for (const personId of affected) {
    const [before, after] = [has(personId, from), has(personId, to)]
    if (before && !after) await announceListsLost(personId, [list], actor)
    // The person who moved it already has it in their response.
    if (!before && after && personId !== actor.id) await announceListsGained(personId, [list], 'member', actor)
  }
}
