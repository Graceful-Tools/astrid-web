/**
 * Inviting someone to a list.
 *
 * `/api/lists/:id/invite` and its v1 twin ran the same nine steps in the same
 * order: rate limit, validate, load the list, check the caller may manage
 * members, check they may grant *this* role, reject existing members, reject
 * duplicate pending invites, create the invitation, send the email.
 * (Task e0613ae5.)
 *
 * This route emails an arbitrary address, with a caller-supplied message, from
 * our domain — which is why the rate limit comes first and why a second copy of
 * these checks is a liability rather than just noise. An earlier round of this
 * same task found the v1 route had no rate limit at all, making the guard
 * bypassable by calling the other path.
 */

import { randomBytes } from 'crypto'
import { isAddressProven } from '@/lib/auth/proven-address'
import { definedOnly } from '@/lib/prisma-values'
import { getPrisma8 } from '@/lib/prisma8'
import { projectAccess } from '@/lib/prisma8-shapes'
import { inviteRateLimiter } from '@/lib/rate-limiter'
import {
  canUserManageMembers,
  canAssignRole,
  getUserRoleInList,
  managesListOnlyThroughProject,
  prismaToTaskList,
} from '@/lib/list-permissions'
import { OWN_SEAT_VIA_PROJECT_BODY } from '@/lib/list-own-seat'
import { sendListInvitationEmail } from '@/lib/email'
import { createLogger } from '@/lib/logger'
import { INVITE_TOKEN_BYTES, INVITE_TOKEN_PREFIX } from '@/lib/invite-token-format'
import { PERSON_COLUMNS } from '@/lib/user-select'

const log = createLogger('list-invite')

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** The link an invitation email carries. */
export const invitationUrl = (token: string): string => `${process.env.NEXTAUTH_URL}/invite/${token}`

/** The hourly limit every kind of invitation shares: null, or how long to wait. */
export async function inviteLimit(inviterId: string): Promise<{ retryAfterSeconds: number } | null> {
  const rate = await inviteRateLimiter.checkRateLimitByKeyAsync(`invite:${inviterId}`)
  return rate.allowed ? null : { retryAfterSeconds: Math.ceil((rate.resetTime - Date.now()) / 1000) }
}

export type InviteFailure = {
  ok: false
  status: 400 | 403 | 404 | 429
  error: string
  /** Present only on 429 — seconds until the caller may retry. */
  retryAfterSeconds?: number
}

export type InviteSuccess = {
  ok: true
  invitation: {
    id: string
    email: string
    role: string | null
    type: string
    createdAt: Date
  }
}

export interface InviterIdentity {
  id: string
  email: string
  name: string | null
}

/**
 * Mint an invitation bearer token.
 *
 * The one generator for `Invitation.token` — `app/api/invitations/route.ts` and
 * `lib/placeholder-user-service.ts` both call this rather than keeping their
 * own (AWTD-989). The shape comes from `lib/invite-token-format.ts`, which
 * `lib/legacy-api-usage.ts` also reads so telemetry strips the token instead of
 * storing it.
 */
export function generateInvitationToken(): string {
  return `${INVITE_TOKEN_PREFIX}${randomBytes(INVITE_TOKEN_BYTES).toString('hex')}`
}

/**
 * Write the invitation the emailed link accepts, then send it. The caller has decided that
 * `inviter` may invite `email` with this role, and has applied the rate limit.
 */
export async function createListInvitation(args: {
  list: { id: string; name: string }
  inviter: { id: string; email?: string | null; name?: string | null }
  email: string
  role: 'admin' | 'member'
  message?: string
  receiverId?: string
}) {
  const { list, inviter, email, role, message, receiverId } = args

  const db = await getPrisma8()
  const invitation = await db.orm.public.Invitation.create({
    email,
    token: generateInvitationToken(),
    type: 'LIST_SHARING',
    listId: list.id,
    role,
    senderId: inviter.id,
    ...definedOnly({ message, receiverId }),
    expiresAt: new Date(Date.now() + INVITE_TTL_MS),
  })

  // Best-effort: the invitation row is what makes the link work, so a mail
  // outage must not fail the request or leave the caller thinking nothing
  // happened. They can resend.
  try {
    await sendListInvitationEmail({
      to: email,
      inviterName: inviter.name || inviter.email || 'Someone',
      listName: list.name,
      // "manager" reads better than "admin" to someone being invited.
      role: role === 'admin' ? 'manager' : 'member',
      invitationUrl: invitationUrl(invitation.token),
      message,
    })
  } catch (emailError) {
    log.error({ err: emailError }, 'Failed to send invitation email')
  }

  return invitation
}

export async function inviteToList(args: {
  listId: string
  inviter: InviterIdentity
  email?: string
  role?: string
  message?: string
}): Promise<InviteSuccess | InviteFailure> {
  const { listId, inviter, email, role, message } = args

  // Rate limit BEFORE anything else, so a limited caller cannot burn queries
  // either.
  const limited = await inviteLimit(inviter.id)
  if (limited) {
    return { ok: false, status: 429, error: 'Too many invitations. Please try again later.', ...limited }
  }

  if (!email || !role) {
    return { ok: false, status: 400, error: 'Email and role are required' }
  }

  // Only these two are grantable by invitation. 'owner' is transferred, not
  // handed out, and 'viewer' is a property of a public list rather than a seat.
  // Narrowing here is what lets canAssignRole below take a real role type
  // instead of a bare string.
  if (role !== 'admin' && role !== 'member') {
    return { ok: false, status: 400, error: "Invalid role. Must be 'admin' or 'member'" }
  }

  const { orm: { public: models } } = await getPrisma8()
  const list = await models.TaskList
    .where({ id: listId })
    .include('owner', user => user.select(...PERSON_COLUMNS))
    .include('listMembers', members => members.include('user', user => user.select(...PERSON_COLUMNS)))
    // A project owner/admin manages the project's lists' members (AWTD-1321).
    .include('project', projectAccess(models))
    .first()

  if (!list) {
    return { ok: false, status: 404, error: 'List not found' }
  }

  const currentUser = {
    id: inviter.id,
    email: inviter.email,
    name: inviter.name,
    createdAt: new Date(),
  }
  const taskList = prismaToTaskList(list)

  if (!canUserManageMembers(currentUser, taskList)) {
    return { ok: false, status: 403, error: 'Access denied' }
  }

  // Separate from the check above on purpose: an admin may invite members but
  // must not be able to mint other admins.
  if (!canAssignRole(currentUser, taskList, role)) {
    return { ok: false, status: 403, error: 'Cannot assign this role' }
  }

  // With what isAddressProven reads, as ADDRESS_PROOF_SELECT asks for it on Prisma 7.
  const existingUser = await models.User
    .where({ email })
    .select('id', 'emailVerified')
    .include('accounts', accounts => accounts.select('provider').limit(1))
    .first()
  if (existingUser) {
    const isOwner = getUserRoleInList({ id: existingUser.id }, list as never) === 'owner'
    const isAlreadyMember = list.listMembers?.some(lm => lm.userId === existingUser.id)

    if (isOwner || isAlreadyMember) {
      return { ok: false, status: 400, error: 'User is already a member of this list' }
    }

    // Inviting yourself is giving yourself a seat (ADEV-1592).
    if (existingUser.id === inviter.id && managesListOnlyThroughProject(currentUser, taskList)) {
      return { ok: false, status: 403, error: OWN_SEAT_VIA_PROJECT_BODY.error }
    }
  }

  const existingInvitation = await models.Invitation
    .where({ email, listId, status: 'PENDING', type: 'LIST_SHARING' })
    .select('id')
    .first()
  if (existingInvitation) {
    return { ok: false, status: 400, error: 'Invitation already pending for this user' }
  }

  const invitation = await createListInvitation({
    list: { id: listId, name: list.name },
    inviter,
    email,
    role,
    message,
    // The receiver sees the invitation in their account, so only once the address is proven theirs.
    receiverId: existingUser && isAddressProven(existingUser) ? existingUser.id : undefined,
  })

  return {
    ok: true,
    invitation: {
      id: invitation.id,
      email: invitation.email,
      role: invitation.role,
      type: invitation.type,
      createdAt: invitation.createdAt,
    },
  }
}
