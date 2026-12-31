/**
 * Sign-in with a short code, for a client whose browser is on another device
 * (RFC 8628, ADEV-1618).
 *
 * The client gets two codes. It polls the token endpoint with the long one while
 * a person types the short one at /oauth/device, on any device, and approves.
 *
 * The known attack is a stranger starting this and talking someone into typing
 * the stranger's code. So:
 *  - every account starts with it off, and the switch turns itself off again;
 *  - the switch is read here, on the server, each time a code is looked up or
 *    decided, so a request that skips the page is refused as well;
 *  - no link carries the code (`verification_uri_complete` is not offered): a
 *    person has to copy it from a screen they are looking at.
 *
 * While the switch is off the client only ever hears `authorization_pending`, so
 * it learns nothing about the account.
 */

import crypto from 'crypto'
import { Prisma } from '@prisma/client'
import { createLogger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { deviceCodeGuessRateLimiter } from '@/lib/rate-limiter'
import {
  normalizeStoredAgentMailbox,
  resolveConsentAgentMailbox,
  type ConsentAgentMailbox,
} from './agent-consent'
import { validateScopes, type OAuthScope } from './oauth-scopes'
import { generateAccessAndRefreshToken, hashToken } from './oauth-token-manager'
import { scopesForReissue } from './scope-narrowing'

const log = createLogger('oauth.device-authorization')

export const DEVICE_CODE_LIFETIME_SECONDS = 10 * 60
export const DEVICE_POLL_INTERVAL_SECONDS = 5
/** Clients time the interval themselves, so allow for a slightly early arrival. */
const POLL_TOLERANCE_MS = 1000
/** How long the account's switch stays on. */
export const DEVICE_SIGN_IN_WINDOW_MS = 60 * 60 * 1000

/** RFC 8628 §6.1: no vowels, so no words, and no characters that look alike. */
const USER_CODE_ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ'
const USER_CODE_LENGTH = 8
const USER_CODE = new RegExp(`^[${USER_CODE_ALPHABET}]{${USER_CODE_LENGTH}}$`)

function newUserCode(): string {
  return Array.from({ length: USER_CODE_LENGTH }, () =>
    USER_CODE_ALPHABET[crypto.randomInt(USER_CODE_ALPHABET.length)]).join('')
}

/** Reads what a person typed: any case, with or without the dash. */
export function normalizeUserCode(typed: string): string | null {
  const code = typed.toUpperCase().replace(/[^A-Z0-9]/g, '')
  return USER_CODE.test(code) ? code : null
}

function hashUserCode(code: string): string {
  const secret = process.env.NEXTAUTH_SECRET
  if (!secret) throw new Error('NEXTAUTH_SECRET is required to store sign-in codes')
  return crypto.createHmac('sha256', secret).update(`device-user-code:v1:${code}`).digest('hex')
}

export interface DeviceAuthorization {
  deviceCode: string
  /** As shown to the person: `BCDF-GHJK`. */
  userCode: string
}

/** `clientId` is the OAuthClient row id. The caller has authenticated the client. */
export async function startDeviceAuthorization(
  clientId: string,
  scopes: OAuthScope[],
): Promise<DeviceAuthorization> {
  const deviceCode = `astrid_device_${crypto.randomBytes(32).toString('hex')}`
  const expiresAt = new Date(Date.now() + DEVICE_CODE_LIFETIME_SECONDS * 1000)

  for (let attempt = 1; ; attempt++) {
    const userCode = newUserCode()
    try {
      await prisma.oAuthDeviceCode.create({
        data: {
          deviceCode: hashToken(deviceCode),
          userCode: hashUserCode(userCode),
          clientId,
          scopes,
          expiresAt,
        },
      })
      return { deviceCode, userCode: `${userCode.slice(0, 4)}-${userCode.slice(4)}` }
    } catch (error) {
      // Two live short codes may not match; draw another.
      const taken = error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002'
      if (!taken || attempt >= 3) throw error
    }
  }
}

/** When the account's switch turns itself off, or null while it is off. */
export async function getDeviceSignInUntil(
  userId: string,
  db: Prisma.TransactionClient = prisma,
): Promise<Date | null> {
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { deviceSignInUntil: true },
  })
  const until = user?.deviceSignInUntil
  return until && until.getTime() > Date.now() ? until : null
}

/**
 * Turning it off also refuses a sign-in that was approved but not yet collected:
 * someone who approves by mistake reaches for this switch. Apps that already
 * hold tokens stay connected.
 */
export async function setDeviceSignIn(userId: string, enabled: boolean): Promise<Date | null> {
  const until = enabled ? new Date(Date.now() + DEVICE_SIGN_IN_WINDOW_MS) : null
  await prisma.$transaction(async tx => {
    // First, for its row lock: an approval under way finishes before the codes are refused.
    await tx.user.update({
      where: { id: userId },
      data: { deviceSignInUntil: until },
      select: { id: true },
    })
    if (!enabled) {
      await tx.oAuthDeviceCode.updateMany({
        where: { userId, approvedAt: { not: null }, usedAt: null, deniedAt: null },
        data: { deniedAt: new Date() },
      })
    }
  })
  return until
}

export interface PendingDeviceSignIn {
  id: string
  client: {
    name: string
    description: string | null
    owner: { id: string; name: string | null; email: string | null } | null
  }
  scopes: OAuthScope[]
  /** The agent identity the app may be approved as, as on the browser consent page. */
  agentMailbox: ConsentAgentMailbox | null
}

export type DeviceCodeRefusal = 'switched_off' | 'too_many_attempts' | 'not_found'

/** What a signed-in person is being asked to approve. */
export async function findPendingDeviceSignIn(
  userId: string,
  typedCode: string,
): Promise<{ ok: true; request: PendingDeviceSignIn } | { ok: false; reason: DeviceCodeRefusal }> {
  // The switch comes first, so a code tried while it is off reveals nothing.
  if (!(await getDeviceSignInUntil(userId))) return { ok: false, reason: 'switched_off' }

  const limit = await deviceCodeGuessRateLimiter.checkRateLimitByKeyAsync(`device-code-guess:${userId}`)
  if (!limit.allowed) return { ok: false, reason: 'too_many_attempts' }

  const code = normalizeUserCode(typedCode)
  if (!code) return { ok: false, reason: 'not_found' }

  const row = await prisma.oAuthDeviceCode.findFirst({
    where: {
      userCode: hashUserCode(code),
      expiresAt: { gt: new Date() },
      approvedAt: null,
      deniedAt: null,
      client: { isActive: true },
    },
    select: {
      id: true,
      scopes: true,
      client: {
        select: {
          name: true,
          description: true,
          tokenEndpointAuthMethod: true,
          user: { select: { id: true, name: true, email: true } },
        },
      },
    },
  })
  if (!row) return { ok: false, reason: 'not_found' }

  const { user: owner, ...client } = row.client
  return {
    ok: true,
    request: {
      id: row.id,
      client: { name: client.name, description: client.description, owner },
      scopes: validateScopes(row.scopes),
      agentMailbox: resolveConsentAgentMailbox({ ...client, owner }),
    },
  }
}

export type DeviceDecision = 'approve' | 'approve_agent' | 'deny'

/**
 * Record the person's answer. Everything is looked up again rather than trusted
 * from the page: the switch may have been turned off since it was drawn.
 */
export async function decideDeviceSignIn(
  userId: string,
  typedCode: string,
  decision: DeviceDecision,
): Promise<{ ok: true; clientName: string } | { ok: false; reason: DeviceCodeRefusal }> {
  const found = await findPendingDeviceSignIn(userId, typedCode)
  if (!found.ok) return found
  const { id, client, agentMailbox } = found.request
  // Never approve as the person when they asked to approve as the agent.
  if (decision === 'approve_agent' && !agentMailbox) return { ok: false, reason: 'not_found' }

  return prisma.$transaction(async tx => {
    // Locked, so the switch cannot be turned off between this read and the answer.
    await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE`
    if (!(await getDeviceSignInUntil(userId, tx))) return { ok: false, reason: 'switched_off' }

    const now = new Date()
    const { count } = await tx.oAuthDeviceCode.updateMany({
      // Repeats the pending check, so of two answers only the first counts.
      where: { id, approvedAt: null, deniedAt: null, expiresAt: { gt: now } },
      data: decision === 'deny'
        ? { userId, deniedAt: now }
        : { userId, approvedAt: now, agentMailbox: decision === 'approve_agent' ? agentMailbox : null },
    })
    return count === 1 ? { ok: true, clientName: client.name } : { ok: false, reason: 'not_found' }
  })
}

export type DevicePollError =
  | 'authorization_pending'
  | 'slow_down'
  | 'access_denied'
  | 'expired_token'
  | 'invalid_grant'

type IssuedTokens = Awaited<ReturnType<typeof generateAccessAndRefreshToken>>

/** One poll by the client. `clientId` is the OAuthClient row id: a code works only for the app that asked. */
export async function redeemDeviceCode(
  deviceCode: string,
  clientId: string,
): Promise<{ ok: true; tokens: IssuedTokens } | { ok: false; error: DevicePollError }> {
  const row = await prisma.oAuthDeviceCode.findFirst({
    where: { deviceCode: hashToken(deviceCode), clientId },
  })
  if (!row || row.usedAt) return { ok: false, error: 'invalid_grant' }

  const now = new Date()
  if (row.expiresAt <= now) return { ok: false, error: 'expired_token' }

  // The pace is fixed rather than raised on each slow_down: VS Code waits once
  // and then returns to the first interval, and would never catch up.
  const earliest = new Date(now.getTime() - DEVICE_POLL_INTERVAL_SECONDS * 1000 + POLL_TOLERANCE_MS)
  const paced = await prisma.oAuthDeviceCode.updateMany({
    where: { id: row.id, OR: [{ lastPolledAt: null }, { lastPolledAt: { lte: earliest } }] },
    data: { lastPolledAt: now },
  })
  if (paced.count === 0) return { ok: false, error: 'slow_down' }

  if (row.deniedAt) return { ok: false, error: 'access_denied' }
  if (!row.approvedAt || !row.userId) return { ok: false, error: 'authorization_pending' }

  const mailbox = normalizeStoredAgentMailbox(row.agentMailbox)
  if (row.agentMailbox && !mailbox) {
    log.error(
      { codeId: row.id, agentMailbox: row.agentMailbox },
      'Device code carries an agent identity this deployment cannot resolve',
    )
    return { ok: false, error: 'invalid_grant' }
  }

  // Before the code is spent, so a failed lookup leaves it usable (AWTD-1521).
  const scopes = await scopesForReissue(clientId, row.scopes, 'device_code')

  // Conditional, so two polls arriving together cannot both be given tokens, and
  // a sign-in called off since it was read above gets none.
  const spent = await prisma.oAuthDeviceCode.updateMany({
    where: { id: row.id, usedAt: null, deniedAt: null },
    data: { usedAt: now },
  })
  if (spent.count !== 1) return { ok: false, error: 'invalid_grant' }

  return { ok: true, tokens: await generateAccessAndRefreshToken(clientId, row.userId, scopes, mailbox) }
}
