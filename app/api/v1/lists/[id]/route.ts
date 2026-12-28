/**
 * Individual List API v1
 *
 * GET /api/v1/lists/:id - Get single list
 * PUT /api/v1/lists/:id - Update list
 * DELETE /api/v1/lists/:id - Delete list
 */

import { NextResponse } from 'next/server'
import { getDeprecationWarning } from '@/lib/api-auth-middleware'
import { prisma } from '@/lib/prisma'
import { trackEventFromRequest, AnalyticsEventType } from '@/lib/analytics-events'
import { agentRefusalBody, refuseDefaultAssignee } from '@/lib/custom-agents/personal-agent'
import { hydrateSingleListFavorite, toggleFavorite } from '@/lib/favorites'
import {
  hydrateSingleListViewPreferences,
  parseListDefaultView,
  resetListViewPreferences,
  saveListViewPreferences,
  splitListViewPreferences,
} from '@/lib/list-view-preferences'
import { withAuth } from '@/lib/api-auth-wrapper'
import { authorizeProjectListMove, collectProjectMemberUserIds } from '@/lib/projects-service'
import { RedisCache } from '@/lib/redis'
import { createLogger } from '@/lib/logger'
import { resolveDefaultAssignees } from '@/lib/default-assignee'
import { canUserManageList, canUserSetListDefaultView, listReadByIdWhere, listVisibilityWhere } from "@/lib/list-permissions"
import { getVisiblePublicWhere } from "@/lib/public-list-org-access"
import { arePublicListsEnabled } from "@/lib/feature-flags"
import { normalizeShowSubtasks } from "@/lib/list-subtask-visibility"
import { normalizeAgentEnabledConfig } from "@/lib/resolve-default-agent"
import { hydratePublicBoardStates } from "@/lib/lists/public-board-states"
import { shapeV1List, V1_LIST_READ_INCLUDE } from "@/lib/lists/v1-list-shape"
import { loadListBackendInfo } from "@/lib/backends/list-wire"
import { audienceForList, recordDeletion } from "@/lib/deletion-log"
import { isListColor } from "@/lib/brand/colors"
import {
  deleteListWithImageRelease,
  ListImageClaimError,
  updateListWithImageOwnership,
} from "@/lib/images/update-list-image"
import { afterListUpdated, validateListUpdate } from "@/services/list-update.service"
import { detachDepartedAgents, NO_DETACHED_AGENTS } from "@/services/departed-member-agents.service"
import { announceDetachedAgents } from "@/services/departed-member-agents-announce"
import { invalidatePublicListsCache } from "@/lib/public-lists-cache"
import { LIST_CONFIGURE_ROUTE_SCOPES, listConfigureViolation } from '@/lib/list-configure-scope'

const log = createLogger('api.v1.lists.id')

type RouteContext = { params: Promise<{ id: string }> }

const FILTER_FIELDS = [
  'sortBy', 'manualSortOrder', 'filterPriority', 'filterAssignee',
  'filterDueDate', 'filterCompletion', 'filterRepeating',
  'filterAssignedBy', 'filterInLists', 'filterProjectField', 'filterHiddenStatuses', 'isFavorite',
  // The list's default view (ADEV-697): `resetView` is any member's own view; `defaultView` is
  // owner/admin only, refused with a 403 below rather than hidden behind the 404.
  'defaultView', 'resetView',
] as const

/**
 * GET /api/v1/lists/:id
 * Get a single list by ID
 */
export const GET = withAuth<RouteContext>(
  { scopes: ['lists:read'], tag: 'v1.lists.id' },
  async (_req, auth, { params }) => {
    const { id } = await params

    // Public lists off (ADEV-884): a non-member gets the same 404 as a list that is
    // not there. Owners and members still read their own list.
    const publicReadable = await arePublicListsEnabled(auth.userId)
    const list = await prisma.taskList.findFirst({
      where: {
        id,
        ...(publicReadable
          ? listReadByIdWhere(auth.userId, await getVisiblePublicWhere(auth.userId))
          : listVisibilityWhere(auth.userId, { includePublic: false })),
      },
      include: V1_LIST_READ_INCLUDE,
    })

    if (!list) {
      return NextResponse.json({ error: 'List not found' }, { status: 404 })
    }

    await hydrateSingleListFavorite(list, auth.userId)
    await hydrateSingleListViewPreferences(list, auth.userId)

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    const defaultAssignees = await resolveDefaultAssignees([list])
    await hydratePublicBoardStates(list)

    return NextResponse.json(
      {
        list: shapeV1List(list, defaultAssignees, await loadListBackendInfo([list]), auth.userId),
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)

/**
 * What the `aiAgentsEnabled` column holds after any v1 write: the object form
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
 * PUT /api/v1/lists/:id
 * Update a list
 */
export const PUT = withAuth<RouteContext>(
  { anyOfScopes: LIST_CONFIGURE_ROUTE_SCOPES, tag: 'v1.lists.id' },
  async (req, auth, { params }) => {
    const { id } = await params
    const body = await req.json()

    // A lists:configure-only token may edit instructions, not everything lists:write can.
    const notPermitted = listConfigureViolation(auth.scopes, body)
    if (notPermitted) {
      return NextResponse.json({ error: 'Forbidden', message: notPermitted }, { status: 403 })
    }

    const isFilterOnlyUpdate = Object.keys(body).every(key =>
      (FILTER_FIELDS as readonly string[]).includes(key)
    )

    // Filter-only updates: any member. Other updates: owner/admin only.
    const existingList = await prisma.taskList.findFirst({
      where: {
        id,
        OR: isFilterOnlyUpdate
          ? [
              { ownerId: auth.userId },
              { listMembers: { some: { userId: auth.userId } } }
            ]
          : [
              { ownerId: auth.userId },
              { listMembers: { some: { userId: auth.userId, role: 'admin' } } }
            ]
      },
      // Load membership so the role can be decided from this payload rather
      // than a second round-trip (task e2803305).
      include: { listMembers: { select: { userId: true, role: true } } }
    })

    if (!existingList) {
      return NextResponse.json(
        { error: 'List not found or insufficient permissions' },
        { status: 404 }
      )
    }

    const isOwnerOrAdmin = canUserManageList({ id: auth.userId }, existingList as never)

    const invalid = isOwnerOrAdmin ? validateListUpdate(existingList, body) : null
    if (invalid) {
      return NextResponse.json({ error: invalid }, { status: 400 })
    }

    // A personal agent becomes the default only by somebody it takes work from (ADEV-1378).
    const refused = isOwnerOrAdmin
      ? await refuseDefaultAssignee({ listId: id, before: existingList.defaultAssigneeId, after: body.defaultAssigneeId, actorId: auth.userId })
      : null
    if (refused) return NextResponse.json(agentRefusalBody(refused), { status: refused.status })

    const updateData: any = {}

    // The list's default view (ADEV-697): one person chooses, once, what everyone with no view of
    // their own sees. Only the people core says may (owner and admin), and never by accident, so
    // it is its own key rather than the sort and filter keys a member's save already sends.
    const defaultView = body.defaultView === undefined ? undefined : parseListDefaultView(body.defaultView)
    if (body.defaultView !== undefined) {
      if (!canUserSetListDefaultView({ id: auth.userId }, existingList as never)) {
        return NextResponse.json(
          { error: 'Only a list owner or admin can set the default view', code: 'LIST_DEFAULT_VIEW_FORBIDDEN' },
          { status: 403 }
        )
      }
      if (!defaultView) {
        return NextResponse.json({ error: 'defaultView must be an object' }, { status: 400 })
      }
      Object.assign(updateData, defaultView)
    }
    const returnsToDefault = body.defaultView !== undefined || body.resetView === true

    if (isOwnerOrAdmin) {
      if (body.name !== undefined) updateData.name = body.name
      if (body.description !== undefined) updateData.description = body.description
      if (body.color !== undefined) {
        if (!isListColor(body.color)) {
          return NextResponse.json({ error: 'Invalid color (must be #rrggbb)' }, { status: 400 })
        }
        updateData.color = body.color
      }
      if (body.imageUrl !== undefined) updateData.imageUrl = body.imageUrl
      if (body.privacy !== undefined) updateData.privacy = body.privacy
      if (body.defaultAssigneeId !== undefined) updateData.defaultAssigneeId = body.defaultAssigneeId
      if (body.defaultPriority !== undefined) updateData.defaultPriority = body.defaultPriority
      if (body.defaultRepeating !== undefined) updateData.defaultRepeating = body.defaultRepeating
      if (body.defaultIsPrivate !== undefined) updateData.defaultIsPrivate = body.defaultIsPrivate
      if (body.defaultDueDate !== undefined) updateData.defaultDueDate = body.defaultDueDate
      if (body.defaultDueTime !== undefined) updateData.defaultDueTime = body.defaultDueTime
      if (body.isVirtual !== undefined) updateData.isVirtual = body.isVirtual
      if (body.virtualListType !== undefined) updateData.virtualListType = body.virtualListType
      if (body.githubRepositoryId !== undefined) updateData.githubRepositoryId = body.githubRepositoryId
      if (body.preferredAiProvider !== undefined) updateData.preferredAiProvider = body.preferredAiProvider
      // Per-list default agent. This field was silently DROPPED here for months
      // while two settings pickers wrote it — the select saved, answered 200,
      // and sprang back on reload. Normalized because clients still send the
      // legacy string[] shape, and stored in the object form so the one real
      // reader (lib/resolve-default-agent.ts) sees a stable shape.
      //
      // On the wire `aiAgentsEnabled` is a plain string[] (see
      // serializeListAgentFields) and the default agent rides in
      // `aiAgentConfig`. A client that sends `aiAgentConfig` is speaking the
      // full shape, so it wins. A client that sends only the array — every
      // iOS/Mac build in the field round-trips whole lists that way — has no
      // field for the default agent, so its write must not wipe the one chosen
      // on the web. Only an explicit object/null clears it.
      if (body.aiAgentConfig !== undefined) {
        updateData.aiAgentsEnabled = storedAgentConfig(body.aiAgentConfig, existingList.aiAgentsEnabled)
      } else if (Array.isArray(body.aiAgentsEnabled)) {
        updateData.aiAgentsEnabled = {
          ...storedAgentConfig(existingList.aiAgentsEnabled),
          enabledTypes: storedAgentConfig(body.aiAgentsEnabled).enabledTypes,
        }
      } else if (body.aiAgentsEnabled !== undefined) {
        updateData.aiAgentsEnabled = storedAgentConfig(body.aiAgentsEnabled, existingList.aiAgentsEnabled)
      }
      // Attach / detach the list to a project status board. iOS's
      // "Create Board" flow POSTs a project then PUTs the list here
      // with { projectId } to attach it; passing null detaches.
      // Without this the projectId was silently dropped and the
      // board never linked to its domain list.
      // The list's owner/admin (isOwnerOrAdmin, above) AND the owner or an admin
      // of every project the list enters or leaves (AWTD-1540, AWTD-1702). A
      // no-op (the project it is already in, or none when it has none) asks nothing.
      if (body.projectId !== undefined) {
        const target: string | null = body.projectId || null
        const current: string | null = existingList.projectId ?? null
        if (target !== current) {
          const moves = [
            { projectId: current, code: 'PROJECT_DETACH_FORBIDDEN', message: 'Only a project owner or admin can move a list out of it' },
            { projectId: target, code: 'PROJECT_ATTACH_FORBIDDEN', message: 'Only a project owner or admin can move a list into it' },
          ]
          for (const move of moves) {
            if (!move.projectId) continue
            const access = await authorizeProjectListMove(move.projectId, auth.userId)
            if (!('error' in access)) continue
            // A project that no longer exists cannot hold the list: leaving it is fine.
            if (access.error === 'not_found' && move.projectId === current) continue
            return access.error === 'not_found'
              ? NextResponse.json({ error: 'Project not found' }, { status: 404 })
              : NextResponse.json({ error: move.message, code: move.code }, { status: 403 })
          }
        }
        updateData.projectId = target
      }
      // Per-list "Recently completed" window. iOS sends the discriminated
      // union from lib/recently-completed-window.ts; null/undefined falls
      // back to the legacy 24h default. We don't validate the shape here —
      // the helper treats unknown shapes as null.
      if (body.recentlyCompletedWindow !== undefined) updateData.recentlyCompletedWindow = body.recentlyCompletedWindow
      // Per-list "show subtasks inline". Written ONLY when the caller sends a
      // real boolean: clients round-trip whole list objects, and a payload
      // that predates the field must leave the stored toggle untouched rather
      // than resetting it.
      const showSubtasks = normalizeShowSubtasks(body.showSubtasks)
      if (showSubtasks !== undefined) updateData.showSubtasks = showSubtasks
      // Claim enrollment (AWTD-1688), on the same terms: only a real boolean
      // writes it, so a client round-tripping an older list shape keeps it.
      if (typeof body.agentClaimRequired === 'boolean') updateData.agentClaimRequired = body.agentClaimRequired
      if (body.listType !== undefined) updateData.listType = body.listType
      // The four TaskList.status* fields used to be applied here (task
      // dc143ab2, when ManageStatusesPanel reordered columns by PUTing
      // { statusOrder }). The panel writes /api/statuses now, and AWTD-853
      // retired the fields: an older client still sends them, and honouring
      // them would store values nothing will ever read back.
      if (body.publicListType !== undefined) updateData.publicListType = body.publicListType
    }

    // isFavorite lives in a per-user table, not on TaskList
    if (body.isFavorite !== undefined) {
      await toggleFavorite(auth.userId, id, body.isFavorite)
    }

    // The hand-arranged order stays on the shared row: people arrange a shared
    // list together. Only the decision to sort BY it is personal, so `sortBy`
    // is a view preference below and this is not. (Jon, 2026-09-13.)
    if (body.manualSortOrder !== undefined) updateData.manualSortOrder = body.manualSortOrder

    // Sort and filters are the CALLER'S, not the list's — they go to this
    // user's own row rather than the shared column, which is what stops one
    // member's filter changing everyone's view (task aa4e7eb0). Allowed for any
    // member, as before: it is their own view they are changing.
    //
    // Setting the default or returning to it ends the caller's own view instead: whatever view
    // keys rode along are not written, and their row goes once the list is updated below, so
    // they follow what the list now holds (the admin who just set it included).
    const { viewPreferences } = splitListViewPreferences(body)
    //
    // A save that only repeats what the caller already sees (a rename that round-trips the whole
    // list) is not a change of view, so it must not give them a row and stop them following the
    // default.
    if (!returnsToDefault && Object.keys(viewPreferences).length > 0) {
      const ownRow = await prisma.userListViewPreference?.findUnique({
        where: { userId_listId: { userId: auth.userId, listId: id } },
        select: { id: true },
      })
      const repeatsDefault = Object.entries(viewPreferences).every(
        ([field, value]) => {
          const stored = (existingList as Record<string, unknown>)[field]
          return (stored === undefined || stored === null ? null : String(stored)) === value
        }
      )
      if (ownRow || !repeatsDefault) {
        await saveListViewPreferences({ userId: auth.userId, listId: id, preferences: viewPreferences })
      }
    }

    // Moving a list out of a project ends the access of everyone who had it only through that
    // project, so their own agents leave the list in the same transaction (ADEV-1374).
    const leavesProject = updateData.projectId !== undefined && updateData.projectId !== (existingList.projectId ?? null)
    const projectPeople = leavesProject ? await collectProjectMemberUserIds([existingList.projectId]) : []
    let detachedAgents = NO_DETACHED_AGENTS

    let list
    try {
      list = await updateListWithImageOwnership({
        listId: id,
        previousImageUrl: existingList.imageUrl,
        nextImageUrl: body.imageUrl,
        userId: auth.userId,
        update: async client => {
          const saved = await client.taskList.update({
            where: { id },
            data: updateData,
            include: V1_LIST_READ_INCLUDE,
          })
          detachedAgents = await detachDepartedAgents(client, { personIds: projectPeople, listIds: [id] })
          // The roster just read still names the agents that left.
          return detachedAgents.seats.length === 0
            ? saved
            : client.taskList.findUniqueOrThrow({ where: { id }, include: V1_LIST_READ_INCLUDE })
        },
      })
    } catch (error) {
      if (error instanceof ListImageClaimError) {
        return NextResponse.json({ error: error.message }, { status: 409 })
      }
      throw error
    }

    if (returnsToDefault) await resetListViewPreferences({ userId: auth.userId, listId: id })

    await hydrateSingleListFavorite(list, auth.userId)
    await hydrateSingleListViewPreferences(list, auth.userId)

    // Everyone who sees this list — its members, and the members of its project
    // before and after a move (board sub-task #3) — must stop reading a cached
    // list set that predates the write (AWTD-1319).
    await invalidateListAudience(audienceForList(existingList), [existingList.projectId, updateData.projectId])
    await invalidatePublicListsCache(existingList.privacy, list.privacy)

    // Going public unassigns the list's tasks; members hear list_updated (AWTD-1401).
    await afterListUpdated({
      before: existingList,
      list,
      sharedFieldsChanged: Object.keys(updateData).length > 0,
      actor: { id: auth.userId, name: auth.user?.name },
    })
    await announceDetachedAgents(detachedAgents, { id: auth.userId, name: auth.user?.name })

    trackEventFromRequest(req, auth.userId, AnalyticsEventType.LIST_EDITED, { listId: id })

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    const defaultAssignees = await resolveDefaultAssignees([list])
    await hydratePublicBoardStates(list)

    return NextResponse.json(
      {
        list: shapeV1List(list, defaultAssignees, await loadListBackendInfo([list]), auth.userId),
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)

/**
 * DELETE /api/v1/lists/:id
 * Delete a list (owner only)
 */
export const DELETE = withAuth<RouteContext>(
  { scopes: ['lists:write'], tag: 'v1.lists.id' },
  async (req, auth, { params }) => {
    const { id } = await params

    const existingList = await prisma.taskList.findFirst({
      where: { id, ownerId: auth.userId }
    })

    if (!existingList) {
      return NextResponse.json(
        { error: 'List not found or you must be the owner to delete' },
        { status: 404 }
      )
    }

    // Best-effort sync bookkeeping — must never block the delete itself.
    try { await recordGoogleOptOutsForDeletedList(id) } catch { /* tombstoning is belt-and-braces */ }
    // Capture who could see the list before the relations disappear. Wrapped
    // because tombstoning must never be the reason a delete fails.
    let listAudience: string[] = []
    let projectMembers: string[] = []
    try {
      const listForAudience = await prisma.taskList.findUnique({
        where: { id },
        select: { ownerId: true, projectId: true, listMembers: { select: { userId: true } } },
      })
      if (listForAudience) listAudience = audienceForList(listForAudience)
      projectMembers = await collectProjectMemberUserIds([listForAudience?.projectId])
    } catch { /* best effort */ }

    await deleteListWithImageRelease(
      id,
      client => client.taskList.delete({ where: { id } }),
    )
    await recordDeletion('list', id, listAudience)
    await invalidateListAudience([...listAudience, ...projectMembers], [])
    await invalidatePublicListsCache(existingList.privacy, null)

    trackEventFromRequest(req, auth.userId, AnalyticsEventType.LIST_DELETED, { listId: id })

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        message: 'List deleted successfully',
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)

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
  const googleLinks = await prisma.externalListLink.findMany({
    where: { astridListId: listId, provider: 'GOOGLE_TASKS' },
  })
  for (const link of googleLinks) {
    const integration = await prisma.integration.findUnique({ where: { id: link.integrationId } })
    if (!integration || integration.revokedAt) continue
    const meta = (integration.metadata as Record<string, string> | null) || {}
    const excluded = new Set(String(meta.excludedTasklists || '').split(',').filter(Boolean))
    excluded.add(link.remoteContainerId)
    await prisma.integration.update({
      where: { id: integration.id },
      data: { metadata: { ...meta, excludedTasklists: Array.from(excluded).slice(-500).join(',') } },
    })
  }
}
