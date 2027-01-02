/**
 * List Invitations API v1
 *
 * GET /api/v1/lists/:id/invitations - Get pending invitations for a list
 * PUT /api/v1/lists/:id/invitations - Change a pending invitation's role
 * DELETE /api/v1/lists/:id/invitations - Cancel a pending invitation by email
 *
 * Invitations are their own resource rather than part of /members: a pending
 * invite has no userId, so it cannot be addressed as /members/[userId]. It is
 * addressed by email here instead.
 */

import { NextResponse } from 'next/server'
import { getDeprecationWarning } from '@/lib/api-auth-middleware'
import { getPrisma8 } from '@/lib/prisma8'
import { isListAdminOrOwner } from '@/lib/list-member-utils'
import { withAuth } from '@/lib/api-auth-wrapper'

type RouteContext = { params: Promise<{ id: string }> }

/** Roles an invitation can be given. Ownership transfer is a separate flow. */
const ASSIGNABLE_INVITE_ROLES = ['admin', 'member']

/** The list with what isListAdminOrOwner reads to say who manages it, its project's people included. */
async function listWithManagers(id: string) {
  const db = await getPrisma8()
  return db.orm.public.TaskList
    .where({ id })
    .include('listMembers', members => members.select('userId', 'role'))
    .include('project', project => project
      .select('ownerId')
      .include('members', members => members.select('userId', 'role')))
    .first()
}

/**
 * GET /api/v1/lists/:id/invitations
 * Get pending invitations for a list
 */
export const GET = withAuth<RouteContext>(
  { scopes: ['lists:read'], tag: 'v1.lists.invitations' },
  async (_req, auth, { params }) => {
    const { id } = await params

    const list = await listWithManagers(id)

    if (!list) {
      return NextResponse.json({ error: 'List not found' }, { status: 404 })
    }

    if (!isListAdminOrOwner(list as any, auth.userId)) {
      return NextResponse.json(
        { error: 'Only list admins and owners can view invitations' },
        { status: 403 }
      )
    }

    const { orm: { public: models } } = await getPrisma8()
    const members = await models.ListMember
      .where({ listId: id })
      .select('userId')
      .include('user', user => user.select('email'))
      .all()
    const memberEmails = members.flatMap(member => member.user?.email || [])

    const invites = await models.ListInvite
      .where({ listId: id })
      .where(invite => invite.email.notIn(memberEmails))
      .include('creator', user => user.select('id', 'name', 'email'))
      .orderBy(invite => invite.createdAt.desc())
      .all()

    const invitations = invites.map(i => ({
      id: i.id,
      email: i.email,
      role: i.role,
      createdAt: i.createdAt.toISOString(),
      createdBy: i.creator ? {
        id: i.creator.id,
        name: i.creator.name,
        email: i.creator.email,
      } : null,
    }))

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        invitations,
        meta: {
          apiVersion: 'v1',
          authSource: auth.source,
        },
      },
      { headers }
    )
  }
)

/**
 * PUT /api/v1/lists/:id/invitations
 * Change a pending invitation's role.
 *
 * Body: { email: string, role: 'admin' | 'member' }
 *
 * The v1 successor to legacy `PATCH /api/lists/:id/members` with
 * `{ email, role, isInvitation: true }` — the one capability the members
 * migration (task dc143ab2) had nowhere to go, because v1 addresses members
 * by userId and a pending invite has none.
 *
 * No last-admin check here, unlike the member role change: an invitation is
 * not yet an admin, so demoting one cannot leave a list without admins.
 */
export const PUT = withAuth<RouteContext>(
  { scopes: ['lists:write'], tag: 'v1.lists.invitations' },
  async (req, auth, { params }) => {
    const { id } = await params
    const body = await req.json()
    const { email, role } = body

    if (!email || typeof email !== 'string') {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 })
    }

    if (!ASSIGNABLE_INVITE_ROLES.includes(role)) {
      return NextResponse.json({ error: 'Invalid role' }, { status: 400 })
    }

    const list = await listWithManagers(id)

    if (!list) {
      return NextResponse.json({ error: 'List not found' }, { status: 404 })
    }

    if (!isListAdminOrOwner(list as any, auth.userId)) {
      return NextResponse.json(
        { error: 'Only list admins and owners can change invitation roles' },
        { status: 403 }
      )
    }

    // Lowercased to match DELETE on this route. Legacy's PATCH compared the
    // raw string, so a role change on a mixed-case invite could miss the row
    // while the cancel of that same invite found it.
    const db = await getPrisma8()
    const updated = await db.orm.public.ListInvite
      .where({ listId: id, email: email.toLowerCase() })
      .updateAndCount({ role })

    if (updated === 0) {
      return NextResponse.json({ error: 'Invitation not found' }, { status: 404 })
    }

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        message: 'Invitation role updated successfully',
        meta: {
          apiVersion: 'v1',
          authSource: auth.source,
        },
      },
      { headers }
    )
  }
)

/**
 * DELETE /api/v1/lists/:id/invitations
 * Cancel a pending invitation
 *
 * Body: { email: string }
 */
export const DELETE = withAuth<RouteContext>(
  { scopes: ['lists:write'], tag: 'v1.lists.invitations' },
  async (req, auth, { params }) => {
    const { id } = await params
    const body = await req.json()
    const { email } = body

    if (!email || typeof email !== 'string') {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 })
    }

    const list = await listWithManagers(id)

    if (!list) {
      return NextResponse.json({ error: 'List not found' }, { status: 404 })
    }

    if (!isListAdminOrOwner(list as any, auth.userId)) {
      return NextResponse.json(
        { error: 'Only list admins and owners can cancel invitations' },
        { status: 403 }
      )
    }

    const db = await getPrisma8()
    const deleted = await db.orm.public.ListInvite
      .where({ listId: id, email: email.toLowerCase() })
      .deleteAndCount()

    if (deleted === 0) {
      return NextResponse.json({ error: 'Invitation not found' }, { status: 404 })
    }

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        message: 'Invitation cancelled successfully',
        meta: {
          apiVersion: 'v1',
          authSource: auth.source,
        },
      },
      { headers }
    )
  }
)
