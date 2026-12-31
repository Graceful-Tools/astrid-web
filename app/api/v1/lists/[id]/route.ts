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
import { nameListAgents } from '@/lib/custom-agents/agent-names'
import { hydrateSingleListFavorite, toggleFavorite } from '@/lib/favorites'
import {
  hydrateSingleListViewPreferences,
  isMemberListUpdate,
  parseListDefaultView,
  resetListViewPreferences,
  saveListViewPreferences,
  splitListViewPreferences,
} from '@/lib/list-view-preferences'
import { withAuth } from '@/lib/api-auth-wrapper'
import { authorizeProjectListMove } from '@/lib/projects-service'
import { resolveDefaultAssignees } from '@/lib/default-assignee'
import { canUserManageList, canUserSetListDefaultView, getUserRoleInList, listReadByIdWhere, listVisibilityWhere } from "@/lib/list-permissions"
import { LIST_PROJECT_PEOPLE, onListWhere } from "@/lib/list-people"
import { hideProjectAddresses } from "@/lib/project-addresses"
import { getVisiblePublicWhere } from "@/lib/public-list-org-access"
import { arePublicListsEnabled } from "@/lib/feature-flags"
import { normalizeShowSubtasks } from "@/lib/list-subtask-visibility"
import { hydratePublicBoardStates } from "@/lib/lists/public-board-states"
import { shapeV1List, V1_LIST_READ_INCLUDE } from "@/lib/lists/v1-list-shape"
import { loadListBackendInfo } from "@/lib/backends/list-wire"
import { ListImageClaimError } from "@/lib/images/update-list-image"
import {
  agentConfigForUpdate,
  deleteListWithSideEffects,
  refuseListUpdate,
  updateListWithSideEffects,
} from "@/services/list-update.service"
import { LIST_CONFIGURE_ROUTE_SCOPES, listConfigureViolation } from '@/lib/list-configure-scope'

type RouteContext = { params: Promise<{ id: string }> }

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
    const shaped = shapeV1List(list, defaultAssignees, await loadListBackendInfo([list]), auth.userId)

    return NextResponse.json(
      {
        list: await hideProjectAddresses(auth.userId, (await nameListAgents([shaped]))[0]),
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)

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

    const isFilterOnlyUpdate = isMemberListUpdate(body)

    // Filter-only updates: any member. Other updates: owner/admin only.
    const existingList = await prisma.taskList.findFirst({
      where: { id, ...onListWhere(auth.userId) },
      // Load membership so the role can be decided from this payload rather
      // than a second round-trip (task e2803305). The project too: its admins
      // manage every list in it (ADEV-1580).
      include: { listMembers: { select: { userId: true, role: true } }, project: LIST_PROJECT_PEOPLE }
    })
    const isOwnerOrAdmin = !!existingList && canUserManageList({ id: auth.userId }, existingList as never)

    if (!existingList || (!isFilterOnlyUpdate && !isOwnerOrAdmin)) {
      return NextResponse.json(
        { error: 'List not found or insufficient permissions' },
        { status: 404 }
      )
    }

    const refused = isOwnerOrAdmin
      ? await refuseListUpdate({ before: existingList, body, actorId: auth.userId })
      : null
    if (refused) return NextResponse.json(refused.body, { status: refused.status })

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
      if (body.color !== undefined) updateData.color = body.color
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
      const agentConfig = agentConfigForUpdate(body, existingList.aiAgentsEnabled)
      if (agentConfig) updateData.aiAgentsEnabled = agentConfig
      // Attach / detach the list to a project status board. iOS's
      // "Create Board" flow POSTs a project then PUTs the list here
      // with { projectId } to attach it; passing null detaches.
      // Without this the projectId was silently dropped and the
      // board never linked to its domain list.
      // The list's owner/admin by a seat of their own AND the owner or an admin
      // of every project the list enters or leaves (AWTD-1540, AWTD-1702), except
      // that the list's owner may always take it out (ADEV-1581). Managing the
      // list through its project is not enough: a project admin could otherwise
      // take somebody else's list out of the project (ADEV-1578, rule R6). A no-op
      // (the project it is already in, or none when it has none) asks nothing.
      if (body.projectId !== undefined) {
        const target: string | null = body.projectId || null
        const current: string | null = existingList.projectId ?? null
        if (target !== current) {
          if (!canUserManageList({ id: auth.userId }, { ...existingList, project: null } as never)) {
            return NextResponse.json(
              { error: 'Only a list owner or admin can move it out of its project', code: 'PROJECT_DETACH_FORBIDDEN' },
              { status: 403 }
            )
          }
          const moves = [
            { projectId: current, code: 'PROJECT_DETACH_FORBIDDEN', message: 'Only a project owner or admin can move a list out of it' },
            { projectId: target, code: 'PROJECT_ATTACH_FORBIDDEN', message: 'Only a project owner or admin can move a list into it' },
          ]
          for (const move of moves) {
            if (!move.projectId) continue
            // An owner always controls where their own list lives (PROJECT_MEMBERSHIP.md R6).
            if (move.projectId === current && getUserRoleInList({ id: auth.userId }, existingList) === 'owner') continue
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

    let list
    try {
      list = await updateListWithSideEffects({
        before: existingList,
        data: updateData,
        actor: { id: auth.userId, name: auth.user?.name },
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

    trackEventFromRequest(req, auth.userId, AnalyticsEventType.LIST_EDITED, { listId: id })

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    const defaultAssignees = await resolveDefaultAssignees([list])
    await hydratePublicBoardStates(list)
    const shaped = shapeV1List(list, defaultAssignees, await loadListBackendInfo([list]), auth.userId)

    return NextResponse.json(
      {
        list: await hideProjectAddresses(auth.userId, (await nameListAgents([shaped]))[0]),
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

    await deleteListWithSideEffects({ listId: id, actor: { id: auth.userId, name: auth.user?.name } })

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
