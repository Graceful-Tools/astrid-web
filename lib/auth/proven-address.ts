/**
 * Whose is an email address? (ADEV-1626)
 *
 * Passkey registration makes an account for whatever unused address it is given, so an account on an
 * address does not show that its holder reads that mailbox. Everything that turns an address into
 * access asks here first. An account that has not proven its address counts as no account: the
 * address is sent an invitation, whose link only the mailbox receives, and the caller is told what
 * they would be told about an address nobody registered.
 */

import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'

/** What `isAddressProven` reads. */
export const ADDRESS_PROOF_SELECT = {
  emailVerified: true,
  accounts: { select: { provider: true }, take: 1 },
} as const

/**
 * Has the holder shown that the address is theirs: by our emailed link, or by signing in with a
 * provider that vouches for it? Providers are only ever linked to an address already proven
 * (`linkAccount` in lib/auth-config.ts), or the second half of this would prove nothing.
 */
export const isAddressProven = (user: { emailVerified: Date | null; accounts?: readonly unknown[] | null }): boolean =>
  !!user.emailVerified || (user.accounts?.length ?? 0) > 0

const ACCOUNT_SELECT = {
  id: true, name: true, email: true, image: true, isAIAgent: true, isPlaceholder: true, ...ADDRESS_PROOF_SELECT,
} as const

type Account = Prisma.UserGetPayload<{ select: typeof ACCOUNT_SELECT }>
type IsIn = (userId: string) => boolean

const normalize = (email: string) => email.trim().toLowerCase()

/**
 * Agents and placeholders are made by the server and cannot be registered by a stranger. `isIn`
 * names the people who have the access already, for whom nothing is given or revealed.
 */
const mayBeAdded = (user: Account, isIn?: IsIn): boolean =>
  isAddressProven(user) || user.isAIAgent || user.isPlaceholder || !!isIn?.(user.id)

const asPerson = ({ id, name, email, image, isAIAgent }: Account) => ({ id, name, email, image, isAIAgent })

/** The account to give access to because somebody typed its address, or null: invite the address. */
export async function accountForAddress(email: string, isIn?: IsIn) {
  const user = await prisma.user.findUnique({ where: { email: normalize(email) }, select: ACCOUNT_SELECT })
  return user && mayBeAdded(user, isIn) ? asPerson(user) : null
}

/** `accountForAddress` for several addresses in one read; those left out are to be invited. */
export async function accountsForAddresses(emails: readonly string[], isIn?: IsIn) {
  const users = await prisma.user.findMany({ where: { email: { in: emails.map(normalize) } }, select: ACCOUNT_SELECT })
  return users.filter(user => mayBeAdded(user, isIn)).map(asPerson)
}
