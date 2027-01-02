/**
 * List-membership changes, in one place (epic 9dedd8aa).
 *
 * The third area the epic names, after tasks and comments, and the one where
 * the surfaces had drifted furthest. They did not merely duplicate work: they
 * emitted DIFFERENT EVENT NAMES and DIFFERENT PAYLOADS for the same act, and
 * the client had been patched to absorb it — `affectedMemberId()` in
 * hooks/task-manager/useTaskListState.ts exists only to try three spellings of
 * "who was affected" because three surfaces each picked their own.
 *
 * What that cost, before this file:
 *
 *   - A role change from iOS/Mac emitted `list_member_updated`, which
 *     useTaskListState does not handle. The member's permissions never changed
 *     in an open web client. The legacy name had the mirror-image bug:
 *     use-cache-sync does not handle `list_member_role_changed`, so that path
 *     left a stale cache. Each name was handled by one half of the client.
 *   - v1 add and remove sent no `listName`, so the toast read "You were
 *     removed from undefined".
 *   - v1 remove said `userId` where the client reads `removedMemberId`.
 *   - v1 add never invalidated the new member's cache, so the list they had
 *     just been given stayed missing from their own view.
 *   - Every membership change through MCP was invisible: no event at all, and
 *     a member cache left stale.
 *
 * Every payload below is the UNION of what the surfaces used to send, so no
 * client loses a field it reads today, and every spelling of the affected
 * member is present rather than the client guessing.
 */
import { prisma } from '@/lib/prisma'
import { createLogger } from '@/lib/logger'
import { broadcastListEvent } from '@/lib/lists/v1-list-shape'
import type { SseEventType } from '@/lib/sse-event-types'
import { recordDeletion } from '@/lib/deletion-log'
import { readPeopleOnAnyList } from '@/lib/list-people-read'
import { assertNotOwnSeatViaProject } from '@/lib/list-own-seat'
import { getUserRoleInList } from '@/lib/list-permissions'
import { MemberViaProjectError, projectRoleOnList } from '@/lib/list-via-project'
import { invalidateMemberCache, invalidateMemberCaches } from '@/lib/list-member-operations'
import { giveAssignedToMeFilter } from '@/services/assigned-to-me-filter.service'
import { DETACH_TRANSACTION, detachDepartedAgents } from '@/services/departed-member-agents.service'
import { announceDetachedAgents } from '@/services/departed-member-agents-announce'

const log = createLogger('services.list-member')

/** What the service needs about the list. Callers access-check it themselves. */
export interface MemberListContext {
  id: string
  name: string
  color?: string | null
  ownerId?: string | null
  listMembers?: Array<{ userId: string }> | null
  /**
   * Whether the list is a saved filter. REQUIRED, not optional: a saved filter
   * accepts AI agents only (task aa4e7eb0), and making this nullable would let
   * a caller that forgot it bypass that silently. Required instead makes the
   * compiler name every call site — the same reasoning as TaskList.color.
   */
  isVirtual: boolean | null
}

export interface MemberActor {
  id: string
  name?: string | null
  email?: string | null
}

export interface AffectedMember {
  id: string
  name?: string | null
  email?: string | null
  image?: string | null
  /**
   * Whether this principal is an AI agent. Only consulted when adding someone
   * to a saved filter, where absence is read as "not an agent" — so a caller
   * that does not select the column gets a refusal rather than a silent
   * bypass. (Task aa4e7eb0.)
   */
  isAIAgent?: boolean | null
}

function actorLabel(actor: MemberActor): string {
  return actor.name || actor.email || 'Someone'
}

/**
 * Any membership change rewrites the roster, so it staleness-marks everyone's
 * cached view of the list, not only the person whose membership changed. The
 * legacy role-change path already invalidated the whole list; add and remove
 * invalidated only the affected member, and v1's add invalidated nobody. This
 * takes the widest of the three, which is the correct one.
 *
 * The affected member is invalidated on their own first because that call is
 * the one pinned by task e27642cc's regression test.
 */
async function invalidateForMembershipChange(
  list: MemberListContext,
  memberId: string,
): Promise<void> {
  await invalidateMemberCache(memberId)
  const others = (await audience(list)).filter(id => id !== memberId)
  if (others.length > 0) await invalidateMemberCaches(others)
}

/** Everyone who can currently see the list, which is who a change concerns. */
function audience(list: MemberListContext): Promise<string[]> {
  return readPeopleOnAnyList([list])
}

/** A saved filter that still has tasks connected to it cannot take members (ADEV-697). */
export class SavedFilterHoldsTasksError extends Error {
  readonly code = 'SAVED_FILTER_HOLDS_TASKS'
  constructor() {
    super('This saved filter still has tasks connected to it. Remove them before sharing it.')
  }
}

/**
 * Sharing a saved filter shares its rule, never tasks. Membership of a list grants its tasks, so
 * a saved filter that was converted from a populated list must be emptied first; a real saved
 * filter holds none (production had 0 of 387 on 2026-12-08).
 */
export async function assertSavedFilterHoldsNoTasks(listId: string): Promise<void> {
  const held = await prisma.taskList.findFirst({
    where: { id: listId, isVirtual: true, tasks: { some: {} } },
    select: { id: true },
  })
  if (held) throw new SavedFilterHoldsTasksError()
}

/** The refusal as a response body, for routes that answer before calling the service. */
export const SAVED_FILTER_HOLDS_TASKS_BODY = {
  error: 'This saved filter still has tasks connected to it. Remove them before sharing it.',
  code: 'SAVED_FILTER_HOLDS_TASKS',
} as const

/**
 * Add a member: write, invalidate their cache, tell everyone.
 *
 * The audience is computed AFTER the write so the new member is in it — they
 * are the one person who most needs the event, and v1 computed it before.
 *
 * Throws OwnSeatViaProjectError for a seat the actor may not give themselves (ADEV-1592).
 */
export async function addListMember(args: {
  list: MemberListContext
  member: AffectedMember
  role: string
  actor: MemberActor
}): Promise<void> {
  const { list, member, role, actor } = args

  await assertNotOwnSeatViaProject({ listId: list.id, actorId: actor.id, memberId: member.id, role })
  await assertSavedFilterHoldsNoTasks(list.id)

  await prisma.listMember.create({
    data: { listId: list.id, userId: member.id, role },
  })

  await announceListMemberAdded({ list, member, role, actor })
  if (member.isAIAgent) await giveAssignedToMeFilter(actor.id)
}

/**
 * Everything that follows a member being added: their cache and everyone's,
 * then the event. Exported for writes that must stay where they are — an
 * invitation accepted in the same transaction that marks it accepted — so they
 * still get the one implementation of what an addition means (spec §5.2 step 6).
 */
export async function announceListMemberAdded(args: {
  list: MemberListContext
  member: AffectedMember
  role: string
  actor: MemberActor
}): Promise<void> {
  const { list, member, role, actor } = args
  await invalidateForMembershipChange(list, member.id)

  await broadcast(list, 'list_member_added', {
    listId: list.id,
    listName: list.name,
    listColor: list.color ?? null,
    inviterName: actorLabel(actor),
    // Three spellings on purpose: newMemberId is what useTaskListState reads
    // first, memberId is the legacy role/remove spelling, and `member` is the
    // object v1 clients read. Dropping any of them breaks a live reader.
    newMemberId: member.id,
    memberId: member.id,
    newMemberEmail: member.email ?? null,
    role,
    member: {
      id: member.id,
      name: member.name ?? null,
      email: member.email ?? null,
      image: member.image ?? null,
      role,
    },
  }, [member.id])
}

/**
 * Change a member's role.
 *
 * The event NAME is load-bearing: useTaskListState handles
 * `list_member_role_changed` and `list_admin_role_granted` and does not handle
 * `list_member_updated`, which is what v1 used to send — so a role change made
 * from iOS never reached an open web client. The admin variant is preserved
 * because the client shows a different toast for a promotion.
 *
 * Somebody in the list's project needs no seat to be a member here (rule R4, ADEV-1581): making them
 * an admin of this one list gives them a seat, and setting them back to member takes it away.
 *
 * Throws OwnSeatViaProjectError when the actor may not make themselves an admin (ADEV-1592), and
 * MemberViaProjectError for a project admin with no seat, whose role here is the project's to change.
 */
export async function changeListMemberRole(args: {
  list: MemberListContext
  member: AffectedMember
  role: string
  actor: MemberActor
}): Promise<boolean> {
  const { list, member, role, actor } = args

  // The list's owner may be in its project too, and owns the list all the same: no seat for them.
  const ownsList = getUserRoleInList({ id: member.id }, list as never) === 'owner'
  const projectRole = ownsList ? null : await projectRoleOnList(list.id, member.id)
  if (projectRole === 'member' && role === 'member') {
    await removeListMember({ list, member, actor })
    return true
  }
  if (projectRole) {
    const seat = await prisma.listMember.findFirst({ where: { listId: list.id, userId: member.id }, select: { id: true } })
    if (!seat && projectRole !== 'member') throw new MemberViaProjectError()
    if (!seat) {
      const person = await prisma.user.findUnique({
        where: { id: member.id }, select: { id: true, name: true, email: true, image: true, isAIAgent: true },
      })
      await addListMember({ list, member: person ?? member, role, actor })
      return true
    }
  }

  // Only a promotion: stepping down is always theirs to do.
  if (role === 'admin') {
    await assertNotOwnSeatViaProject({ listId: list.id, actorId: actor.id, memberId: member.id, role })
  }

  // updateMany, not update: the count is an authoritative "was there a row",
  // in one round trip and without throwing, which is how callers answer 404.
  // Two of the three surfaces already did it this way.
  const result = await prisma.listMember.updateMany({
    where: { listId: list.id, userId: member.id },
    data: { role },
  })
  if (result.count === 0) return false

  await invalidateForMembershipChange(list, member.id)

  await broadcast(list, role === 'admin' ? 'list_admin_role_granted' : 'list_member_role_changed', {
    listId: list.id,
    listName: list.name,
    listColor: list.color ?? null,
    memberId: member.id,
    userId: member.id,
    updatedBy: actorLabel(actor),
    newRole: role,
    role,
  })

  return true
}

/**
 * Remove a member, and with them the agents they registered (ADEV-1374).
 *
 * The audience is taken BEFORE the delete, so the person removed still hears
 * that they were — otherwise the one client that must react is the one client
 * left out.
 */
export async function removeListMember(args: {
  list: MemberListContext
  member: AffectedMember
  actor: MemberActor
}): Promise<boolean> {
  const { list, member, actor } = args

  // deleteMany for the same reason changeListMemberRole uses updateMany: the
  // count answers "did this membership exist" without throwing.
  const detached = await prisma.$transaction(async tx => {
    const result = await tx.listMember.deleteMany({
      where: { listId: list.id, userId: member.id },
    })
    if (result.count === 0) return null
    return detachDepartedAgents(tx, { personIds: [member.id], listIds: [list.id] })
  }, DETACH_TRANSACTION)
  if (!detached) return false

  await announceListMemberRemoved({ list, member, actor })
  await announceDetachedAgents(detached, actor)
  return true
}

/**
 * Everything that follows a member leaving or being removed. `list` must be
 * the roster as it was BEFORE the removal — that is what puts the removed
 * member in the audience. Exported for the leave and ownership-transfer paths,
 * whose writes carry their own rules (spec §5.2 step 6).
 */
export async function announceListMemberRemoved(args: {
  list: MemberListContext
  member: AffectedMember
  actor: MemberActor
}): Promise<void> {
  const { list, member, actor } = args
  const recipients = await audience(list)

  // Still here through the project: only their role changed. Saying "removed" would take a list they
  // can open off their device, now or at its next sync (ADEV-1581).
  const projectRole = await projectRoleOnList(list.id, member.id)
  if (projectRole) {
    const role = projectRole === 'member' ? 'member' : 'admin'
    await invalidateForMembershipChange(list, member.id)
    await broadcastTo(list, recipients, 'list_member_role_changed', {
      listId: list.id,
      listName: list.name,
      listColor: list.color ?? null,
      memberId: member.id,
      userId: member.id,
      updatedBy: actorLabel(actor),
      newRole: role,
      role,
    })
    return
  }

  // A delta sync carries no removal for a list the person can still read (a
  // public list), so tell their clients it is gone (ADEV-902, ADEV-899). The
  // audience is the removed person alone: nobody else lost the list. Never
  // throws (recordDeletion swallows its own failures).
  await recordDeletion('list', list.id, [member.id])

  await invalidateForMembershipChange(list, member.id)

  await broadcastTo(list, recipients, 'list_member_removed', {
    listId: list.id,
    listName: list.name,
    listColor: list.color ?? null,
    removedMemberId: member.id,
    memberId: member.id,
    userId: member.id,
    removedBy: actorLabel(actor),
  })
}

async function broadcast(
  list: MemberListContext,
  type: SseEventType,
  data: Record<string, unknown>,
  extraRecipients: string[] = [],
): Promise<void> {
  await broadcastTo(list, [...(await audience(list)), ...extraRecipients], type, data)
}

/**
 * Recipients who can still see the list also get it whole, as `v1List`
 * (AWTD-1046). A member just removed cannot, and gets `data` alone.
 */
async function broadcastTo(
  list: MemberListContext,
  recipients: string[],
  type: SseEventType,
  data: Record<string, unknown>,
): Promise<void> {
  try {
    await broadcastListEvent({
      listId: list.id,
      recipients,
      type,
      // Every membership event carries one; v1's three did not, and a consumer
      // that orders or de-duplicates on it saw undefined.
      timestamp: new Date().toISOString(),
      data,
    })
  } catch (err) {
    log.error({ err, type }, 'Failed to broadcast list membership event')
  }
}

/** A list with its roster, as a roster replace reads it before and after. */
export type RosterSnapshot = Omit<MemberListContext, 'listMembers'> & {
  listMembers: Array<{ userId: string; role: string; user?: { name?: string | null; email?: string | null } | null }>
}

/**
 * Announce each member a wholesale roster replace added or dropped — the legacy
 * list PUT's adminIds/memberIds, which rewrites the roster in one transaction
 * and used to send only list_updated. Best-effort: the write is done.
 */
export async function announceRosterChanges(args: {
  before: RosterSnapshot
  after: RosterSnapshot
  actor: MemberActor
}): Promise<void> {
  const { before, after, actor } = args
  const beforeIds = new Set(before.listMembers.map(m => m.userId))
  const afterIds = new Set(after.listMembers.map(m => m.userId))
  try {
    for (const m of after.listMembers.filter(m => !beforeIds.has(m.userId))) {
      await announceListMemberAdded({
        list: after,
        member: { id: m.userId, name: m.user?.name, email: m.user?.email },
        role: m.role,
        actor,
      })
    }
    for (const m of before.listMembers.filter(m => !afterIds.has(m.userId))) {
      await announceListMemberRemoved({ list: before, member: { id: m.userId }, actor })
    }
  } catch (err) {
    log.error({ err }, 'Failed to announce roster changes')
  }
}

