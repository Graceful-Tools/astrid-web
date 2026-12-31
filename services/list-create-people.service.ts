/**
 * The people named when a list is created, for every REST create (ADEV-1488).
 *
 * The Add list window sends emails and a list made from a task sends admin ids. Only the legacy
 * create understood them, so once the web moved to v1 "Shared with" added nobody and still said
 * "List created". Both creates now ask here.
 *
 * An email means what it means in Add member: an account joins, and an address without one, or whose
 * account has not proven it is theirs, is invited (ADEV-1626).
 * (The legacy create used to make an account for any address typed, and mail a link nothing could
 * accept.)
 */

import { accountsForAddresses } from '@/lib/auth/proven-address'
import { agentRefusalBody, refuseOthersAgents } from '@/lib/custom-agents/personal-agent'
import { createListInvitation } from '@/lib/list-invite'
import { createLogger } from '@/lib/logger'
import { inviteRateLimiter } from '@/lib/rate-limiter'

const log = createLogger('services.list-create-people')

interface NamedPeople {
  adminIds?: unknown
  memberIds?: unknown
  memberEmails?: unknown
  defaultAssigneeId?: string | null
}

type NewListPeople =
  | {
      ok: true
      /** Everyone but the owner, each once. */
      members: Array<{ userId: string; role: 'admin' | 'member' }>
      /** Addresses to invite once the list exists. */
      newEmails: string[]
    }
  | { ok: false; status: 400 | 403 | 429; body: { error: string } }

/** The list as strings, `[]` when absent, or null when it is anything else. */
function strings(value: unknown): string[] | null {
  if (value === undefined || value === null) return []
  return Array.isArray(value) && value.every(item => typeof item === 'string') ? value : null
}

/** Who goes on the list and who is invited, or why it may not be created. Writes nothing. */
export async function resolveNewListPeople(ownerId: string, named: NamedPeople): Promise<NewListPeople> {
  const adminIds = strings(named.adminIds)
  const memberIds = strings(named.memberIds)
  const typedEmails = strings(named.memberEmails)
  if (!adminIds || !memberIds || !typedEmails) {
    return { ok: false, status: 400, body: { error: 'adminIds, memberIds and memberEmails must be arrays of strings' } }
  }
  const emails = [...new Set(typedEmails.map(email => email.trim().toLowerCase()).filter(Boolean))]
  if (emails.some(email => !/^[^\s@]+@[^\s@]+$/.test(email))) {
    return { ok: false, status: 400, body: { error: 'memberEmails must be email addresses' } }
  }

  // Only their own personal agents, as members or as the default assignee (ADEV-1378).
  const refused = await refuseOthersAgents(ownerId, {
    ids: [named.defaultAssigneeId, ...adminIds, ...memberIds],
    emails,
  })
  if (refused) return { ok: false, status: refused.status, body: agentRefusalBody(refused) }

  const accounts = emails.length === 0
    ? []
    : await accountsForAddresses(emails, userId => userId === ownerId)
  const known = new Set(accounts.map(account => account.email))
  const newEmails = emails.filter(email => !known.has(email))

  // Each invitation is mail to an address the caller chose, so it counts against the same limit as
  // inviting one by one. Asked before the list exists: a refusal must not leave half of it behind.
  for (let i = 0; i < newEmails.length; i++) {
    const rate = await inviteRateLimiter.checkRateLimitByKeyAsync(`invite:${ownerId}`)
    if (!rate.allowed) {
      return { ok: false, status: 429, body: { error: 'Too many invitations. Please try again later.' } }
    }
  }

  // Admins last, so somebody named twice keeps the higher role.
  const roles = new Map<string, 'admin' | 'member'>()
  for (const id of [...memberIds, ...accounts.map(account => account.id)]) roles.set(id, 'member')
  for (const id of adminIds) roles.set(id, 'admin')
  roles.delete(ownerId)

  return { ok: true, members: Array.from(roles, ([userId, role]) => ({ userId, role })), newEmails }
}

/** Invite the addresses nobody was added for. Best-effort: the list exists, and one failure must not stop the rest. */
export async function inviteNewListPeople(args: {
  list: { id: string; name: string }
  inviter: { id: string; email?: string | null; name?: string | null }
  emails: string[]
}): Promise<void> {
  const { list, inviter, emails } = args
  for (const email of emails) {
    try {
      await createListInvitation({ list, inviter, email, role: 'member' })
    } catch (err) {
      log.error({ err, listId: list.id }, 'Failed to invite somebody to a new list')
    }
  }
}
