/**
 * List Members API v1
 *
 * GET /api/v1/lists/:id/members - Get all members of a list
 * POST /api/v1/lists/:id/members - Add a member to a list
 */

import { NextResponse } from 'next/server'
import { getDeprecationWarning } from '@/lib/api-auth-middleware'
import { prisma } from '@/lib/prisma'
import {
  addListMember,
  assertSavedFilterHoldsNoTasks,
  SAVED_FILTER_HOLDS_TASKS_BODY,
  SavedFilterHoldsTasksError,
} from '@/services/list-member.service'
import { accountForAddress } from '@/lib/auth/proven-address'
import { isCustomAgentEmail } from '@/lib/brand/agent-emails'
import { nameAgents, nameListAgents } from '@/lib/custom-agents/agent-names'
import { agentMembership, agentRefusal, agentRefusalBody } from '@/lib/custom-agents/personal-agent'
import { isListAdminOrOwner } from '@/lib/list-member-utils'
import { OWN_SEAT_VIA_PROJECT_BODY, OwnSeatViaProjectError } from '@/lib/list-own-seat'
import { projectMembersOfList, projectOfRoster } from '@/lib/list-via-project'
import { sendListInvitationEmail } from '@/lib/email'
import { randomBytes } from 'crypto'
import { withAuth } from '@/lib/api-auth-wrapper'
import { createLogger } from '@/lib/logger'
import { getUserRoleInList, hasExplicitListRole, PROJECT_ACCESS_INCLUDE } from "@/lib/list-permissions"

const log = createLogger('v1.lists.members')

type RouteContext = { params: Promise<{ id: string }> }

/**
 * GET /api/v1/lists/:id/members
 * Get all members of a list
 */
export const GET = withAuth<RouteContext>(
  { scopes: ['lists:read'], tag: 'v1.lists.members' },
  async (_req, auth, { params }) => {
    const { id } = await params

    const list = await prisma.taskList.findUnique({
      where: { id },
      include: {
        // The project decides project members' role on its lists (AWTD-1321).
        ...PROJECT_ACCESS_INCLUDE,
        owner: {
          select: { id: true, name: true, email: true, image: true, isAIAgent: true }
        },
        listMembers: {
          include: {
            user: {
              select: { id: true, name: true, email: true, image: true, isAIAgent: true }
            }
          }
        }
      }
    })

    if (!list) {
      return NextResponse.json({ error: 'List not found' }, { status: 404 })
    }

    // Members may see other members — Jon's call on task 10579245, aligning v1
    // with the legacy route. Previously admin-or-owner only, so the same user
    // saw their collaborators on web and got a 403 on iOS.
    //
    // Read access, not management access: hasExplicitListRole covers owner,
    // admin and plain member. Adding/removing members below still requires
    // isListAdminOrOwner, which is why this is a separate check rather than a
    // relaxation of that one.
    if (!hasExplicitListRole({ id: auth.userId }, list as never)) {
      // A public list is browsable by strangers, so 403 would break the page —
      // but the member list carries email addresses, so it is returned EMPTY
      // rather than populated. Matches the legacy shape exactly, viewer role
      // included.
      if (list.privacy === 'PUBLIC') {
        return NextResponse.json({ members: [], user_role: 'viewer' })
      }
      return NextResponse.json(
        { error: 'You do not have permission to view members' },
        { status: 403 }
      )
    }

    const memberEmails = new Set(
      list.listMembers.map(m => m.user.email).filter(Boolean) as string[]
    )
    if (list.owner.email) {
      memberEmails.add(list.owner.email)
    }

    // Invitation(LIST_SHARING), matching where Add Member now writes — see the
    // note on the create below. Only the fields this response already used are
    // read, so the shape is unchanged. (Task 706230e3.)
    const pendingInvites = await prisma.invitation.findMany({
      where: {
        listId: id,
        type: 'LIST_SHARING',
        status: 'PENDING',
        NOT: {
          email: { in: Array.from(memberEmails) }
        }
      },
      orderBy: { createdAt: 'desc' }
    })

    const [{ listMembers }] = await nameListAgents([list])
    const members = [
      {
        id: list.owner.id,
        name: list.owner.name,
        email: list.owner.email,
        image: list.owner.image,
        role: 'owner' as const,
        isOwner: true,
        isAdmin: false,
        // list-members-manager tells agents apart from people by this field.
        // Legacy carries it; without it every AI agent renders as an ordinary
        // user — and since undefined is falsy, PEOPLE still render correctly,
        // which is what would have hidden the bug. (Task dc143ab2)
        isAIAgent: list.owner.isAIAgent ?? false,
        type: 'member' as const,
      },
      ...listMembers.map(member => ({
        id: member.user.id,
        name: member.user.name,
        email: member.user.email,
        image: member.user.image,
        role: member.role === 'admin' ? 'admin' as const : 'member' as const,
        isOwner: false,
        isAdmin: member.role === 'admin',
        isAIAgent: member.user.isAIAgent ?? false,
        type: 'member' as const,
      })),
      ...pendingInvites.map(invite => ({
        id: `invite_${invite.id}`,
        name: null,
        email: invite.email,
        image: null,
        role: invite.role as 'admin' | 'member',
        isOwner: false,
        // A pending invite is an email, not a user yet — nothing to be an
        // agent. Stated rather than omitted so the key is always present.
        isAIAgent: false,
        type: 'invite' as const,
      }))
    ]

    // The people here through the project, apart, so that an app which does not know about them
    // offers no Remove that cannot work (ADEV-1581). Absent while the caller has no project members.
    const projectMembers = await projectMembersOfList(list as never, auth.userId)
    const project = await projectOfRoster(list as never, projectMembers)

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        members,
        ...(projectMembers ? { projectMembers } : {}),
        ...(project ? { project } : {}),
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)

/**
 * POST /api/v1/lists/:id/members
 * Add a member to a list
 *
 * Body: { email: string, role?: 'admin' | 'member' }
 *
 * Owners and admins; a member may add their own personal agent (ADEV-1378).
 */
export const POST = withAuth<RouteContext>(
  { scopes: ['lists:write'], tag: 'v1.lists.members' },
  async (req, auth, { params }) => {
    const { id } = await params
    const body = await req.json()
    const { email, role = 'member' } = body

    if (!email || typeof email !== 'string') {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 })
    }

    if (role !== 'admin' && role !== 'member') {
      return NextResponse.json(
        { error: 'Role must be "admin" or "member"' },
        { status: 400 }
      )
    }

    const list = await prisma.taskList.findUnique({
      where: { id },
      include: {
        // The project decides project members' role on its lists (AWTD-1321).
        ...PROJECT_ACCESS_INCLUDE,
        owner: {
          select: { id: true, name: true, email: true, image: true, isAIAgent: true }
        },
        listMembers: {
          include: {
            user: {
              select: { id: true, name: true, email: true, image: true, isAIAgent: true }
            }
          }
        }
      }
    })

    if (!list) {
      return NextResponse.json({ error: 'List not found' }, { status: 404 })
    }

    // A personal agent is its owner's to add (ADEV-1378): any member who can edit the list may bring
    // their own, as a member, and an admin may not add somebody else's.
    const isAdmin = isListAdminOrOwner(list as any, auth.userId)
    const agentVerdict = isCustomAgentEmail(email) ? await agentMembership(email.toLowerCase(), id, auth.userId) : null
    if (isAdmin && agentVerdict && !agentVerdict.allowed) {
      const refused = await agentRefusal(agentVerdict)
      return NextResponse.json(agentRefusalBody(refused), { status: refused.status })
    }
    if (!isAdmin && !(agentVerdict?.allowed && role === 'member')) {
      return NextResponse.json(
        { error: 'Only list admins and owners can add members' },
        { status: 403 }
      )
    }

    const user = await accountForAddress(email, userId => hasExplicitListRole({ id: userId }, list as never))

    // No account, or none that has proven the address is theirs → create an invitation instead
    if (!user) {
      const inviter = await prisma.user.findUnique({
        where: { id: auth.userId },
        select: { name: true, email: true }
      })

      const token = randomBytes(32).toString('hex')

      // Invitation, not ListInvite. /api/invitations/:token — the route the
      // emailed link resolves against — reads Invitation and has no knowledge
      // of ListInvite, so a row written there could never be accepted and the
      // recipient hit a dead end. type/listId/role are what its LIST_SHARING
      // branch upserts the ListMember from. (Task 706230e3.)
      const existingInvitation = await prisma.invitation.findFirst({
        where: {
          listId: id,
          email: email.toLowerCase(),
          type: 'LIST_SHARING',
          status: 'PENDING',
        }
      })

      if (existingInvitation) {
        return NextResponse.json(
          { error: 'An invitation has already been sent to this email' },
          { status: 400 }
        )
      }

      await prisma.invitation.create({
        data: {
          type: 'LIST_SHARING',
          listId: id,
          email: email.toLowerCase(),
          token,
          role,
          senderId: auth.userId,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        }
      })

      try {
        await sendListInvitationEmail({
          to: email.toLowerCase(),
          inviterName: inviter?.name || inviter?.email || 'Someone',
          listName: list.name,
          role: role === 'admin' ? 'manager' : 'member',
          invitationUrl: `${process.env.NEXTAUTH_URL}/invite/${token}`,
        })
      } catch (emailError) {
        // Invitation row is created either way; the email is best-effort
        log.error({ err: emailError }, 'Failed to send invitation email')
      }

      const headers: Record<string, string> = {}
      const deprecationWarning = getDeprecationWarning(auth)
      if (deprecationWarning) {
        headers['X-Deprecation-Warning'] = deprecationWarning
      }

      return NextResponse.json(
        {
          message: 'Invitation sent successfully',
          invitation: {
            email: email.toLowerCase(),
            role,
            status: 'pending',
          },
          meta: { apiVersion: 'v1', authSource: auth.source },
        },
        { headers }
      )
    }

    if (getUserRoleInList({ id: user.id }, list as never) === 'owner') {
      return NextResponse.json(
        { error: 'User is already the owner of this list' },
        { status: 400 }
      )
    }

    const existingMember = list.listMembers.find(m => m.userId === user.id)
    if (existingMember) {
      return NextResponse.json(
        { error: 'User is already a member of this list' },
        { status: 400 }
      )
    }

    try {
      await assertSavedFilterHoldsNoTasks(list.id)
    } catch (error) {
      if (error instanceof SavedFilterHoldsTasksError) {
        return NextResponse.json(SAVED_FILTER_HOLDS_TASKS_BODY, { status: 409 })
      }
      throw error
    }

    try {
      await addListMember({
        list,
        member: {
          id: user.id,
          name: user.name,
          email: user.email,
          image: user.image,
          isAIAgent: user.isAIAgent,
        },
        role,
        actor: { id: auth.userId, name: auth.user?.name, email: auth.user?.email },
      })
    } catch (error) {
      if (error instanceof OwnSeatViaProjectError) {
        return NextResponse.json(OWN_SEAT_VIA_PROJECT_BODY, { status: 403 })
      }
      throw error
    }

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        message: 'Member added successfully',
        member: {
          id: user.id,
          name: (await nameAgents([user], [id]))[0].name,
          email: user.email,
          image: user.image,
          role,
          isOwner: false,
          isAdmin: role === 'admin',
          // Same field the GET reports — a member added through POST must not
          // arrive without it and render as a person. (Task dc143ab2)
          isAIAgent: user.isAIAgent ?? false,
          type: 'member' as const,
        },
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)
