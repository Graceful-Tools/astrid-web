/**
 * Creating, changing and deleting a list, for every transport (AWTD-1401, ADEV-1469, ADEV-1479).
 *
 * REST (/api/v1/lists, /api/lists and the image upload), the MCP handlers and the legacy members
 * route call this: `refuseListUpdate` before a save, then `updateListWithSideEffects` or
 * `deleteListWithSideEffects` for the write and everything that follows it. A route that creates
 * a list writes the row itself, since each accepts its own fields, then calls `afterListCreated`. A
 * transport keeps its authentication, scopes, permission check, the fields it
 * accepts and its response shape. A new side effect goes here, once.
 *
 * Clients PUT the WHOLE list object on every save (web's settings panels, every
 * iOS/Mac build), so each guard acts only on a field that CHANGES. An unchanged
 * stale value — a default assignee who has since left, a status list's own
 * `listType` — must not turn an unrelated rename into a 400.
 */

import type { MutationUpdateInput } from '@prisma/orm-postgres/orm-client'
import type { Contract } from '@/generated/prisma8/contract'
import { definedOnly, toJsonColumn } from '@/lib/prisma-values'
import { isListColor } from '@/lib/brand/colors'
import { agentRefusalBody, refuseDefaultAssignee } from '@/lib/custom-agents/personal-agent'
import { isRealAssigneeId } from '@/lib/default-assignee'
import { audienceForList, recordDeletion } from '@/lib/deletion-log'
import { deleteListWithImageRelease, updateListWithImageOwnership } from '@/lib/images/update-list-image'
import { canConvertListFlavor } from '@/lib/list-flavors'
import { hasListAccess } from '@/lib/list-member-utils'
import type { ListWithPeople, ProjectWithPeople } from '@/lib/list-people'
import { broadcastListEvent, type V1ListRow } from '@/lib/lists/v1-list-shape'
import { createLogger } from '@/lib/logger'
import { getPrisma8 } from '@/lib/prisma8'
import { projectList, projectPeople, v1List, withTaskCount, type Models } from '@/lib/prisma8-shapes'
import { collectProjectMemberUserIds } from '@/lib/projects-service'
import { invalidatePublicListsCache } from '@/lib/public-lists-cache'
import { RedisCache } from '@/lib/redis'
import { getEnabledAgentTypes, normalizeAgentEnabledConfig } from '@/lib/resolve-default-agent'
import { broadcastToUsers } from '@/lib/sse-utils'
import { giveAssignedToMeFilter } from '@/services/assigned-to-me-filter.service'
import { announceDetachedAgents } from '@/services/departed-member-agents-announce'
import { detachDepartedAgents, NO_DETACHED_AGENTS } from '@/services/departed-member-agents.service'
import { unassignTasksOnListGoingPublic } from '@/services/list-public-unassign'
import { announceProjectAccessChange } from '@/services/project-member-announce'

const log = createLogger('services.list-update')

/** What a caller is told when a colour is not `#rrggbb`, on a create or a save. */
export const INVALID_LIST_COLOR = 'Invalid color (must be #rrggbb)'

/** The stored list as the caller loads it before the write. */
export interface ListBeforeUpdate {
  id: string
  ownerId: string
  privacy?: string | null
  listType?: string | null
  defaultAssigneeId?: string | null
  projectId?: string | null
  imageUrl?: string | null
  aiAgentsEnabled?: unknown
  listMembers: Array<{ userId: string; role: string }>
  /** Loaded with LIST_PROJECT_PEOPLE: its people are on the list too (ADEV-1580). */
  project: ProjectWithPeople | null
}

export interface ListActor {
  id: string
  name?: string | null
}

/** The columns a save may write. */
type ListUpdateData = MutationUpdateInput<Contract, 'TaskList', 'public'>

/** A list as `V1_LIST_READ_INCLUDE` reads it, from a query on `v1List`. */
const v1ListRow = (row: Parameters<typeof withTaskCount>[0]) => withTaskCount(row) as unknown as V1ListRow

const readV1List = async (models: Models, id: string): Promise<V1ListRow | null> => {
  const row = await v1List(models).where({ id }).first()
  return row && v1ListRow(row)
}

/** The fields of a save that have rules. */
interface GuardedListFields {
  defaultAssigneeId?: unknown
  listType?: unknown
  color?: unknown
}

/**
 * Reject a save that would break the list's invariants. Returns the 400 message,
 * or null when the save may proceed.
 */
export function validateListUpdate(before: ListBeforeUpdate, body: GuardedListFields): string | null {
  const assignee = body.defaultAssigneeId
  if (
    typeof assignee === 'string' &&
    assignee !== before.defaultAssigneeId &&
    isRealAssigneeId(assignee) &&
    !hasListAccess(before as never, assignee)
  ) {
    return 'Default assignee must be a current member of the list'
  }

  // Board columns hold invariants (a task in at most one status) that a
  // conversion would silently violate, so only regular ⇄ label is allowed.
  const listType = body.listType
  if (
    typeof listType === 'string' &&
    listType !== (before.listType || 'regular') &&
    !canConvertListFlavor(before.listType, listType)
  ) {
    return 'Only regular and label lists can be converted between each other'
  }

  if (body.color !== undefined && !isListColor(body.color)) {
    return INVALID_LIST_COLOR
  }

  return null
}

/**
 * Why a settings save may not proceed, or null. Ask it once the transport has decided the caller
 * may change this list's settings, and before anything is written.
 */
export async function refuseListUpdate(args: {
  before: ListBeforeUpdate
  body: GuardedListFields
  actorId: string
}): Promise<{ status: number; body: { error: string } } | null> {
  const { before, body, actorId } = args
  const invalid = validateListUpdate(before, body)
  if (invalid) return { status: 400, body: { error: invalid } }

  // A personal agent becomes the default only by somebody it takes work from (ADEV-1378).
  const refused = await refuseDefaultAssignee({
    listId: before.id,
    before: before.defaultAssigneeId,
    after: body.defaultAssigneeId,
    actorId,
  })
  return refused ? { status: refused.status, body: agentRefusalBody(refused) } : null
}

/**
 * What the `aiAgentsEnabled` column holds after any write: the object form
 * with EVERY key present, so the reader (lib/resolve-default-agent.ts) and the
 * serializer (serializeListAgentFields) see one shape, never `undefined`.
 *
 * `allowMemberAssignment` is carried through rather than rebuilt from the two
 * keys this used to know about. It is a security opt-in with no UI yet, so
 * dropping it here would mean any list edit silently REVOKED it — the failure
 * would look like the setting never worked (task 0672b69b). It is the one key
 * written only when set, since absence already means "not opted in".
 */
function storedAgentConfig(
  value: unknown,
  previous?: unknown,
): { enabledTypes: string[]; defaultAgentId: string | null; allowMemberAssignment?: true } {
  const config = normalizeAgentEnabledConfig(value)
  const carried = normalizeAgentEnabledConfig(previous)
  // A write that NAMES the key decides it — the list settings switch sends
  // true or false (AWTD-1493). Only a write that omits it carries the old
  // value, so an old client still cannot revoke it by accident.
  const named =
    typeof value === 'object' && value !== null && !Array.isArray(value) &&
    typeof (value as Record<string, unknown>).allowMemberAssignment === 'boolean'
  const allowMemberAssignment = named ? config.allowMemberAssignment : carried.allowMemberAssignment
  return {
    enabledTypes: config.enabledTypes,
    defaultAgentId: config.defaultAgentId ?? null,
    // Written only when actually granted. Absent already means "not opted in"
    // to normalizeAgentEnabledConfig, so persisting `false` would add a key to
    // every list on the system to say what its absence already says.
    ...(allowMemberAssignment ? { allowMemberAssignment: true as const } : {}),
  }
}

/**
 * The `aiAgentsEnabled` value a save writes, or undefined when it names neither field.
 *
 * On the wire `aiAgentsEnabled` is a plain string[] (see serializeListAgentFields) and the
 * default agent rides in `aiAgentConfig`. A client that sends `aiAgentConfig` is speaking the
 * full shape, so it wins. A client that sends only the array — every iOS/Mac build in the field
 * round-trips whole lists that way — has no field for the default agent, so its write must not
 * wipe the one chosen on the web. Only an explicit object/null clears it.
 */
export function agentConfigForUpdate(
  body: { aiAgentConfig?: unknown; aiAgentsEnabled?: unknown },
  previous: unknown,
): ReturnType<typeof storedAgentConfig> | undefined {
  if (body.aiAgentConfig !== undefined) return storedAgentConfig(body.aiAgentConfig, previous)
  if (Array.isArray(body.aiAgentsEnabled)) {
    return {
      ...storedAgentConfig(previous),
      enabledTypes: storedAgentConfig(body.aiAgentsEnabled).enabledTypes,
    }
  }
  return body.aiAgentsEnabled === undefined ? undefined : storedAgentConfig(body.aiAgentsEnabled, previous)
}

/**
 * Everything that follows creating a list, once: the cached list sets and public pages, and the
 * live event to everyone else on it. Call it when the list and its first members are written. The
 * creator is not sent the event, as for the other list changes: their app has the response.
 *
 * Best-effort: the list IS created, so nothing here may tell the caller it failed.
 */
export async function afterListCreated(args: { listId: string; actor: ListActor }): Promise<void> {
  const { listId, actor } = args

  let list: V1ListRow | null = null
  try {
    const db = await getPrisma8()
    list = await readV1List(db.orm.public, listId)
  } catch (err) {
    log.error({ err, listId }, 'Failed to read who can see a new list')
  }

  const audience = list ? audienceForList(list) : [actor.id]
  await invalidateListAudience(audience, [list?.projectId])
  // Unread means unknown: clear the public pages rather than leave a new list off them.
  await invalidatePublicListsCache(null, list ? list.privacy : 'PUBLIC')

  // Made with an agent already on it, which turns that agent on.
  if (list?.listMembers?.some(member => member.user?.isAIAgent)) await giveAssignedToMeFilter(actor.id)

  const recipients = audience.filter(id => id !== actor.id)
  if (!list || recipients.length === 0) return
  try {
    await broadcastListEvent({ listId, recipients, type: 'list_created', data: list })
  } catch (err) {
    log.error({ err, listId }, 'Failed to broadcast list_created')
  }
}

/**
 * Write a list's columns, then do everything that follows, once: agents that leave with their
 * people, the cached list sets and public pages, the going-public unassign, and the live events.
 *
 * Throws ListImageClaimError when `data.imageUrl` belongs to another list. Returns the saved row
 * in the shape of V1_LIST_READ_INCLUDE, before any viewer's own state is laid over it.
 */
export async function updateListWithSideEffects(args: {
  before: ListBeforeUpdate
  data: ListUpdateData
  actor: ListActor
}) {
  const { before, data, actor } = args
  const listId = before.id
  const projectBefore = before.projectId ?? null
  const projectAfter = data.projectId === undefined ? projectBefore : (data.projectId as string | null)

  // Moving a list out of a project ends the access of everyone who had it only through that
  // project, so their own agents leave the list in the same transaction (ADEV-1374).
  const leaving = projectAfter === projectBefore ? [] : await collectProjectMemberUserIds([projectBefore])
  let detachedAgents = NO_DETACHED_AGENTS
  const moved = projectAfter === projectBefore ? null : await loadListMove(listId, projectBefore, projectAfter)
  // Moving in gives the project's people the list, so the next delta sends them its older tasks (ADEV-1599).
  const joinsProject = projectAfter !== null && projectAfter !== projectBefore

  const list = await updateListWithImageOwnership({
    listId,
    previousImageUrl: before.imageUrl ?? null,
    nextImageUrl: data.imageUrl as string | null | undefined,
    userId: actor.id,
    update: async tx => {
      const columns = { ...definedOnly(data), ...(joinsProject ? { projectJoinedAt: new Date() } : {}) } as ListUpdateData
      const row = await v1List(tx.orm.public).where({ id: listId }).updateFirst(columns)
      detachedAgents = await detachDepartedAgents(tx, { personIds: leaving, listIds: [listId], leftProject: leaving })
      // The row just read still names the agents that left, and a default assignee who did.
      const saved = row && (leaving.length === 0 ? v1ListRow(row) : await readV1List(tx.orm.public, listId))
      if (!saved) throw new Error(`List ${listId} was deleted before it could be saved`)
      return saved
    },
  })

  // Everyone who sees this list — its members, and the members of its project
  // before and after a move (board sub-task #3) — must stop reading a cached
  // list set that predates the write (AWTD-1319).
  await invalidateListAudience(audienceForList(before), [projectBefore, projectAfter])
  await invalidatePublicListsCache(before.privacy, list.privacy)
  await afterListUpdated({ before, list, sharedFieldsChanged: Object.keys(data).length > 0, actor })
  await announceDetachedAgents(detachedAgents, actor)
  // Whoever reached the list through one of the two projects gained or lost it (ADEV-1581).
  if (moved) await announceProjectAccessChange({ ...moved, actor })
  // Clients save whole lists, so only an agent that was not on before counts as turned on.
  const agentsBefore = getEnabledAgentTypes(before.aiAgentsEnabled)
  if (getEnabledAgentTypes(data.aiAgentsEnabled).some(type => !agentsBefore.includes(type))) {
    await giveAssignedToMeFilter(actor.id)
  }

  return list
}

/** The list and the people of the project it leaves and the one it enters. */
async function loadListMove(listId: string, from: string | null, to: string | null) {
  const { orm: { public: models } } = await getPrisma8()
  const people = (id: string | null) => id ? models.Project.with(projectPeople(models)).where({ id }).first() : null
  const [list, before, after] = await Promise.all([
    models.TaskList.with(projectList(models)).where({ id: listId }).first(),
    people(from),
    people(to),
  ])
  return list && { list, from: before, to: after }
}

/**
 * Unassign a newly public list's tasks, then tell the other members (AWTD-1401).
 * Best-effort — the list IS saved, so nothing here may become the reason the
 * caller is told it failed.
 */
async function afterListUpdated(args: {
  before: ListBeforeUpdate
  list: V1ListRow
  sharedFieldsChanged: boolean
  actor: ListActor
}): Promise<void> {
  const { before, list, sharedFieldsChanged, actor } = args

  // A public list has no assignees (AWTD-1109). Only on the transition: a later
  // save of an already-public list must not sweep tasks assigned since.
  if (list.privacy === 'PUBLIC' && before.privacy !== 'PUBLIC') {
    const { unassigned, failed } = await unassignTasksOnListGoingPublic({
      listId: before.id,
      actorId: actor.id,
      actorName: actor.name ?? undefined,
    })
    log.info({ listId: before.id, unassigned, failed }, 'List became public; unassigned its tasks')
  }

  if (!sharedFieldsChanged) return

  // Its own people as before, and those of the project it is in now: after a move out, the old
  // project's people can no longer read the list, so they are not sent it.
  const people = new Set([...audienceForList({ ...before, project: null }), ...audienceForList(list)])
  const recipients = [...people].filter(id => id !== actor.id)
  if (recipients.length === 0) return

  // Per-user favorite state is the caller's; each viewer gets their own in
  // `v1List` (AWTD-1046).
  // Likewise `followsDefaultView` is the actor's: every recipient reads their own in `v1List`
  // (ADEV-697), so an admin who sets the default must not tell others they follow nothing.
  const {
    isFavorite: _isFavorite,
    favoriteOrder: _favoriteOrder,
    followsDefaultView: _followsDefaultView,
    ...data
  } = list
  try {
    await broadcastListEvent({ listId: before.id, recipients, type: 'list_updated', data })
  } catch (err) {
    log.error({ err, listId: before.id }, 'Failed to broadcast list_updated')
  }
}

/**
 * Delete a list, then do everything that follows, once: the sync opt-outs, the tombstone, the
 * cached list sets and public pages, and the live event. The caller has checked that the actor
 * may delete it.
 */
export async function deleteListWithSideEffects(args: { listId: string; actor: ListActor }): Promise<void> {
  const { listId, actor } = args

  // Best-effort sync bookkeeping — must never block the delete itself.
  try { await recordGoogleOptOutsForDeletedList(listId) } catch { /* tombstoning is belt-and-braces */ }

  // Who could see the list, read before the relations disappear. Wrapped
  // because bookkeeping must never be the reason a delete fails.
  let before: { name: string; privacy: string } | null = null
  let audience: string[] = []
  try {
    const { orm: { public: models } } = await getPrisma8()
    const list = await models.TaskList
      .where({ id: listId })
      .select('name', 'privacy', 'ownerId')
      .include('listMembers', members => members.select('userId'))
      .include('project', projectPeople(models))
      .first()
    if (list) {
      before = list
      audience = audienceForList(list)
    }
  } catch (err) {
    log.error({ err, listId }, 'Failed to read who could see a list before deleting it')
  }

  await deleteListWithImageRelease(listId)

  await recordDeletion('list', listId, audience)
  await invalidateListAudience(audience, [])
  // Unread means unknown: clear the public pages rather than leave a deleted list on them.
  await invalidatePublicListsCache(before ? before.privacy : 'PUBLIC', null)

  const recipients = audience.filter(id => id !== actor.id)
  if (recipients.length === 0) return
  try {
    await broadcastToUsers(recipients, {
      type: 'list_deleted',
      timestamp: new Date().toISOString(),
      // Web's list state reads `id`; its cache and astrid-core read `listId`.
      data: {
        id: listId,
        listId,
        listName: before?.name ?? null,
        deleterName: actor.name ?? null,
        userId: actor.id,
      },
    })
  } catch (err) {
    log.error({ err, listId }, 'Failed to broadcast list_deleted')
  }
}

/**
 * Clear every cached list set — legacy and v1 — for a list's audience plus the
 * members of the given projects. GET /api/v1/lists caches for five minutes, so
 * a write that skips this stays invisible to iOS/Android/Windows that long
 * (AWTD-1319). Best effort: a Redis outage must not fail the write.
 */
async function invalidateListAudience(audience: string[], projectIds: Array<string | null | undefined>) {
  try {
    const userIds = new Set([...audience, ...(await collectProjectMemberUserIds(projectIds))])
    await Promise.all(Array.from(userIds, userId => RedisCache.invalidate.userListsAllVersions(userId)))
  } catch (error) {
    log.error({ err: error }, 'Failed to invalidate list caches after a list write')
  }
}

/**
 * A deleted list may mirror a Google tasklist that survives the delete — a
 * client in an all-lists auto-link mode would faithfully resurrect the list
 * from it. Record the tasklist as opted-out on every affected user's
 * integration BEFORE the cascade removes the link rows.
 */
async function recordGoogleOptOutsForDeletedList(listId: string) {
  const { ExternalListLink, Integration } = (await getPrisma8()).orm.public
  const googleLinks = await ExternalListLink
    .where({ astridListId: listId, provider: 'GOOGLE_TASKS' })
    .select('integrationId', 'remoteContainerId')
    .all()
  for (const link of googleLinks) {
    const integration = await Integration.where({ id: link.integrationId }).select('id', 'revokedAt', 'metadata').first()
    if (!integration || integration.revokedAt) continue
    const meta = (integration.metadata as Record<string, string> | null) || {}
    const excluded = new Set(String(meta.excludedTasklists || '').split(',').filter(Boolean))
    excluded.add(link.remoteContainerId)
    await Integration.where({ id: integration.id }).updateAndCount({
      metadata: toJsonColumn({ ...meta, excludedTasklists: Array.from(excluded).slice(-500).join(',') }),
    })
  }
}
