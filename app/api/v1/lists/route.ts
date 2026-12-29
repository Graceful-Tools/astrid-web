/**
 * Lists API v1
 *
 * RESTful endpoint for list operations
 * GET /api/v1/lists - List all accessible lists
 * POST /api/v1/lists - Create list
 */

import { NextResponse } from 'next/server'
import { DEFAULT_LIST_COLOR, isListColor } from '@/lib/brand/colors'
import { getDeprecationWarning } from '@/lib/api-auth-middleware'
import { prisma } from '@/lib/prisma'
import { nameListAgents } from '@/lib/custom-agents/agent-names'
import { getMultipleListTaskCounts } from '@/lib/task-count-utils'
import { resolveDefaultAssignees, pickDefaultAssignee } from '@/lib/default-assignee'
import { trackEventFromRequest, AnalyticsEventType } from '@/lib/analytics-events'
import { hydrateListFavorites } from '@/lib/favorites'
import { hydrateListViewPreferences } from '@/lib/list-view-preferences'
import { RedisCache } from '@/lib/redis'
import { invalidatePublicListsCache } from '@/lib/public-lists-cache'
import { withAuth } from '@/lib/api-auth-wrapper'
import { conditionalJson } from '@/lib/conditional-get'
import { createLogger } from '@/lib/logger'
import type { V1List, V1UserSummary } from '@/lib/api-contracts/v1-ios-shapes'
import type { V1ListCreateRequest } from '@/lib/api-contracts/v1-request-shapes'
import { isV1ListPrivacy, V1_LIST_PRIVACY_VALUES } from '@/lib/api-contracts/v1-request-shapes'
import { listVisibilityWhere, listAccessGainedSinceWhere } from '@/lib/list-permissions'
import { authorizeProjectAttach, collectProjectMemberUserIds } from '@/lib/projects-service'
import { projectModeGate } from '@/lib/project-mode'
import { broadcastListEvent, invitationsVisibleTo } from '@/lib/lists/v1-list-shape'
import { DEFAULT_LIST_SHOW_SUBTASKS } from '@/lib/list-subtask-visibility'
import { getDeletionsSince } from '@/lib/deletion-log'
import { serializeListAgentFields } from '@/lib/resolve-default-agent'
import { listBackendFields, loadListBackendInfo } from '@/lib/backends/list-wire'
import { LIST_CONFIGURE_ROUTE_SCOPES, listConfigureViolation } from '@/lib/list-configure-scope'
import {
  createListWithImageOwnership,
  ListImageClaimError,
} from '@/lib/images/update-list-image'
import { inviteNewListPeople, resolveNewListPeople } from '@/services/list-create-people.service'

const log = createLogger('v1.lists')

const LISTS_CACHE_TTL_SECONDS = 300 // matches the legacy /api/lists cache

/**
 * GET /api/v1/lists
 * Get all lists accessible to the authenticated user.
 *
 * Query params:
 * - updatedSince (ISO 8601): if set, return only lists updated after this
 *   timestamp and skip the cache (incremental sync). Without this param the
 *   response is cached in Redis for 5 minutes; mutation paths invalidate
 *   via RedisCache.invalidate.userLists which wipes both this and the
 *   legacy cache key (pattern: `lists:user:${userId}*`).
 */
export const GET = withAuth(
  { scopes: ['lists:read'], tag: 'v1.lists' },
  async (req, auth) => {
    // Before the read (AWTD-1470): a client sends it back as `updatedSince`
    // instead of its own clock. Never cached — the payload below may be.
    const serverTime = new Date().toISOString()
    const { searchParams } = new URL(req.url)
    const updatedSince = searchParams.get('updatedSince')

    // Project-derived visibility (task 6c20d125). Keeps this route's long-standing
    // exclusion of PUBLIC lists — iOS syncs only lists the user belongs to.
    const baseWhere = listVisibilityWhere(auth.userId, { includePublic: false })

    // A delta also carries lists the caller was added to since the cursor:
    // sharing creates a ListMember row and leaves the list's updatedAt alone
    // (ADEV-1257).
    const where = updatedSince
      ? {
          AND: [
            baseWhere,
            {
              OR: [
                { updatedAt: { gt: new Date(updatedSince) } },
                listAccessGainedSinceWhere(auth.userId, new Date(updatedSince)),
              ],
            },
          ],
        }
      : baseWhere

    const fetchLists = () =>
      prisma.taskList.findMany({
        where,
        include: {
          owner: {
            select: { id: true, name: true, email: true, image: true, isAIAgent: true, aiAgentType: true }
          },
          listMembers: {
            include: {
              user: { select: { id: true, name: true, email: true, image: true, isAIAgent: true, aiAgentType: true } }
            }
          },
          listInvites: {
            select: { id: true, listId: true, email: true, role: true, token: true, createdAt: true, createdBy: true }
          }
        },
        // A full read has one order: unordered, Postgres answered differently from one request to the
        // next, and a project board drew its lists in that order (ADEV-1277).
        orderBy: updatedSince ? { updatedAt: 'desc' } : [{ createdAt: 'asc' }, { id: 'asc' }],
      })

    // Cache only full syncs — incremental requests bypass cache so clients
    // always see the freshest delta.
    const lists = updatedSince
      ? await fetchLists()
      : await RedisCache.getOrSet(
          RedisCache.keys.userListsV1(auth.userId),
          fetchLists,
          LISTS_CACHE_TTL_SECONDS
        )

    await hydrateListFavorites(lists, auth.userId)
    // Sort/filters belong to the viewer, not the list (task aa4e7eb0).
    // After the cache read, like favorites: the cached payload is the shared
    // row, so merging before caching would serve one user's view to another.
    await hydrateListViewPreferences(lists, auth.userId)

    const listIds = lists.map(list => list.id)
    const taskCounts = await getMultipleListTaskCounts(listIds, { includeCompleted: false })

    // One query for every list's default assignee. See lib/default-assignee.ts
    // for why the "unassigned" sentinel and the N+1 both matter. (dc143ab2)
    const assigneeMap = await resolveDefaultAssignees(lists)

    // backend, remote and supports (AWTD-1222). No query unless a list here
    // is GitHub-backed.
    const backendInfo = await loadListBackendInfo(lists)

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    const responseTimestamp = new Date().toISOString()

    // A tombstone for a list the caller can see NOW is stale: removed and
    // re-added between two syncs leaves one, and the client applies deletions
    // after upserts, so it would delete the list it was just sent (ADEV-1257).
    const tombstoned = updatedSince
      ? await getDeletionsSince('list', auth.userId, new Date(updatedSince))
      : undefined
    const stillVisible = tombstoned?.length
      ? new Set(
          (
            await prisma.taskList.findMany({
              where: { AND: [baseWhere, { id: { in: tombstoned } }] },
              select: { id: true },
            })
          ).map(row => row.id),
        )
      : undefined
    const deletedListIds = stillVisible
      ? tombstoned!.filter(id => !stillVisible.has(id))
      : tombstoned

    // Everything that describes state, and nothing that moves per request: the
    // ETag is a hash of exactly this (AWTD-1509).
    const state = {
        // Bound to the iOS contract: if a future edit drops or renames a key
        // iOS decodes, tsc fails here rather than the app breaking at runtime.
        lists: await nameListAgents(lists.map((list: any): V1List => ({
          id: list.id,
          ownerId: list.ownerId,
          name: list.name,
          description: list.description || '',
          color: list.color || DEFAULT_LIST_COLOR,
          imageUrl: list.imageUrl,
          privacy: list.privacy,
          isFavorite: list.isFavorite,
          favoriteOrder: list.favoriteOrder,
          owner: list.owner,
          listMembers: list.listMembers,
          invitations: invitationsVisibleTo(list, auth.userId),
          taskCount: taskCounts[list.id] || 0,
          isVirtual: list.isVirtual,
          virtualListType: list.virtualListType,
          sortBy: list.sortBy,
          manualSortOrder: list.manualSortOrder,
          filterPriority: list.filterPriority,
          filterAssignee: list.filterAssignee,
          filterDueDate: list.filterDueDate,
          filterCompletion: list.filterCompletion,
          filterRepeating: list.filterRepeating,
          filterAssignedBy: list.filterAssignedBy,
          filterInLists: list.filterInLists,
          filterProjectField: list.filterProjectField ?? null,
          filterHiddenStatuses: list.filterHiddenStatuses ?? null,
          followsDefaultView: list.followsDefaultView ?? false,
          defaultPriority: list.defaultPriority,
          defaultRepeating: list.defaultRepeating,
          defaultAssigneeId: list.defaultAssigneeId,
          // Parity with legacy, which returns raw rows. All three are read by
          // the web and absent from this projection until now; a missing field
          // here is not an error, it is a feature silently switched off.
          defaultAssignee: pickDefaultAssignee(list.defaultAssigneeId, assigneeMap) as V1UserSummary | null,
          ...serializeListAgentFields(list.aiAgentsEnabled),
          publicListType: list.publicListType ?? null,
          defaultIsPrivate: list.defaultIsPrivate,
          defaultDueDate: list.defaultDueDate,
          githubRepositoryId: list.githubRepositoryId,
          preferredAiProvider: list.preferredAiProvider,
          projectId: list.projectId ?? null,
          listType: list.listType ?? 'regular',
          recentlyCompletedWindow: list.recentlyCompletedWindow ?? null,
          showSubtasks: list.showSubtasks ?? DEFAULT_LIST_SHOW_SUBTASKS,
          agentClaimRequired: list.agentClaimRequired ?? false,
          ...listBackendFields(list, backendInfo),
          createdAt: list.createdAt,
          updatedAt: list.updatedAt
        }))),
        // Deltas report deleted lists so a client can drop them. Lists are
        // hard-deleted, so without this an incremental sync leaves them on
        // screen. Absent on a full fetch, keeping that response unchanged.
        ...(deletedListIds ? { deletedIds: deletedListIds } : {}),
    }

    // A client quoting the last ETag gets 304 and no body when nothing it can
    // see has changed, membership included (AWTD-1509).
    return conditionalJson(
      req,
      'lists',
      {
        ...state,
        // Lists are not paged, so there is never a `nextCursor` here.
        serverTime,
        meta: {
          total: lists.length,
          apiVersion: 'v1',
          authSource: auth.source,
          // Incremental-sync metadata: clients pass `timestamp` back as
          // `updatedSince` on the next poll to fetch only changed lists.
          timestamp: responseTimestamp,
          isIncremental: !!updatedSince,
        },
      },
      { tagged: state, headers }
    ) as never
  }
)

/**
 * POST /api/v1/lists
 * Create a new list
 */
export const POST = withAuth(
  { anyOfScopes: LIST_CONFIGURE_ROUTE_SCOPES, tag: 'v1.lists' },
  async (req, auth) => {
    // Typed rather than `any` so a misspelled field is a build error instead of
    // one that silently never applies. Not validation — see the note in
    // lib/api-contracts/v1-request-shapes.ts. (Task 87e19910.)
    const body = (await req.json()) as V1ListCreateRequest

    // A lists:configure-only token may set up a list, not everything lists:write can.
    const notPermitted = listConfigureViolation(auth.scopes, body)
    if (notPermitted) {
      return NextResponse.json({ error: 'Forbidden', message: notPermitted }, { status: 403 })
    }

    // Trimmed and non-blank, as legacy has always required. A bare typeof check
    // passes "   ", which creates a list that renders as an unidentifiable
    // blank row. (Task e0613ae5.)
    if (!body.name || typeof body.name !== 'string' || body.name.trim() === '') {
      return NextResponse.json(
        { error: 'name is required and must be a string' },
        { status: 400 }
      )
    }
    const name = body.name.trim()

    // The Postgres enum rejects an unknown label as a driver error, which the
    // route would surface as a 500. A caller who sends a bad value deserves a
    // 400 saying so. (Task 87e19910.)
    if (body.privacy !== undefined && !isV1ListPrivacy(body.privacy)) {
      return NextResponse.json(
        { error: `privacy must be one of: ${V1_LIST_PRIVACY_VALUES.join(', ')}` },
        { status: 400 }
      )
    }

    // Created IN the project in the one write, so there is no create-then-PATCH
    // window with an orphan list (AWTD-1702). Membership is enough: the caller
    // owns what they create, so nothing of anyone else's is exposed. Moving an
    // existing list is stricter (PUT /api/v1/lists/:id).
    const projectId = typeof body.projectId === 'string' && body.projectId ? body.projectId : null
    if (projectId) {
      const gated = await projectModeGate(auth.userId)
      if (gated) return gated
      const access = await authorizeProjectAttach(projectId, auth.userId)
      if ('error' in access) {
        return access.error === 'not_found'
          ? NextResponse.json({ error: 'Project not found' }, { status: 404 })
          : NextResponse.json(
              { error: 'You are not a member of this project', code: 'PROJECT_CREATE_FORBIDDEN' },
              { status: 403 },
            )
      }
    }

    // As on every later save, which would refuse a list created with anything else.
    if (body.color && !isListColor(body.color)) {
      return NextResponse.json({ error: 'Invalid color (must be #rrggbb)' }, { status: 400 })
    }

    const people = await resolveNewListPeople(auth.userId, body)
    if (!people.ok) return NextResponse.json(people.body, { status: people.status })

    let list
    try {
      list = await createListWithImageOwnership(
        body.imageUrl,
        auth.userId,
        client => client.taskList.create({
          data: {
            name,
            description: body.description || '',
            color: body.color || DEFAULT_LIST_COLOR,
            imageUrl: body.imageUrl,
            privacy: body.privacy || 'PRIVATE',
            ownerId: auth.userId,
            projectId,
            // Saved, not left null: a client that reads a missing sort as Manual (ADEV-894).
            sortBy: 'auto',
            defaultAssigneeId: body.defaultAssigneeId,
            defaultPriority: body.defaultPriority,
            defaultRepeating: body.defaultRepeating,
            defaultIsPrivate: body.defaultIsPrivate,
            defaultDueDate: body.defaultDueDate,
            githubRepositoryId: body.githubRepositoryId,
            preferredAiProvider: body.preferredAiProvider,
            listMembers: { create: people.members },
          },
          include: {
            owner: {
              select: { id: true, name: true, email: true, image: true, isAIAgent: true, aiAgentType: true }
            },
            listMembers: {
              include: {
                user: { select: { id: true, name: true, email: true, image: true, isAIAgent: true, aiAgentType: true } }
              }
            }
          },
        }),
      )
    } catch (error) {
      if (error instanceof ListImageClaimError) {
        return NextResponse.json({ error: error.message }, { status: 409 })
      }
      throw error
    }

    await inviteNewListPeople({ list, inviter: auth.user, emails: people.newEmails })
    const memberIds = people.members.map(member => member.userId)

    // Invalidate user-lists cache for everyone who can see the new list.
    // Pattern delete (`lists:user:${userId}*`) wipes both the legacy
    // `/api/lists` cache and the v1 cache key in one shot.
    try {
      // A list created in a project is visible to the whole project at once.
      const projectMemberIds = projectId ? await collectProjectMemberUserIds([projectId]) : []
      const userIdsToInvalidate = Array.from(new Set([auth.userId, ...memberIds, ...projectMemberIds]))
      // Pass the list id: userLists used to wipe `members:list:*` for every
      // list on the platform, and now clears only the lists it is told about
      // (task 21dc1119). This is a brand-new list, so there is nothing cached
      // for it yet, but naming it keeps the call correct if that changes.
      await Promise.all(
        userIdsToInvalidate.map(uid => RedisCache.invalidate.userLists(uid, [list.id])),
      )
    } catch (invalidateError) {
      log.error({ err: invalidateError }, 'Failed to invalidate user-lists cache after POST')
    }

    await invalidatePublicListsCache(null, list.privacy)

    // The people put on it hear now, not at their next sync. Best-effort: the list exists.
    if (memberIds.length > 0) {
      try {
        await broadcastListEvent({ listId: list.id, recipients: memberIds, type: 'list_created', data: list })
      } catch (broadcastError) {
        log.error({ err: broadcastError }, 'Failed to broadcast list_created')
      }
    }

    trackEventFromRequest(req, auth.userId, AnalyticsEventType.LIST_ADDED, { listId: list.id })

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        list: {
          ...(await nameListAgents([list]))[0],
          taskCount: 0
        },
        meta: {
          apiVersion: 'v1',
          authSource: auth.source,
        },
      },
      { status: 201, headers }
    )
  }
)
