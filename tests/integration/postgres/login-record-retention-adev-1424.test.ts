import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1424: the nightly prune of login records signs nobody out.
 *
 * Real rows, because which ones go is decided by SQL: null refresh expiries, the
 * oldest row per person and app, and UTC timestamps in zone-less columns.
 */
const prefix = runPrefix('loginretention')
const NOW = new Date('2026-12-28T08:00:00Z')
const ago = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000)
const ahead = (days: number) => ago(-days)
const DELETE = { now: NOW, env: { OAUTH_TOKEN_PRUNE: 'delete' } }

let prisma: PrismaClient
let retention: typeof import('@/lib/oauth/login-record-retention')
let listConnections: typeof import('@/lib/connections/list-connections').listConnections
let me: string
let other: string
let app: string

let sequence = 0
interface TokenSeed {
  created: Date
  expires: Date
  refreshExpires?: Date
  revoked?: Date
  userId?: string
}
async function token({ created, expires, refreshExpires, revoked, userId = me }: TokenSeed): Promise<string> {
  const key = `${prefix}-${sequence++}`
  const row = await prisma.oAuthToken.create({
    data: {
      accessToken: `${key}-access`,
      refreshToken: refreshExpires ? `${key}-refresh` : null,
      clientId: app,
      userId,
      scopes: ['tasks:read'],
      createdAt: created,
      expiresAt: expires,
      refreshExpiresAt: refreshExpires ?? null,
      revokedAt: revoked ?? null,
    },
  })
  return row.id
}
const code = async (expires: Date, used?: Date): Promise<string> =>
  (await prisma.oAuthAuthorizationCode.create({
    data: {
      code: `${prefix}-${sequence++}-code`, clientId: app, userId: me,
      redirectUri: 'https://example.test/callback', scopes: ['tasks:read'], expiresAt: expires, usedAt: used ?? null,
    },
  })).id

const tokensLeft = async () =>
  (await prisma.oAuthToken.findMany({ where: { clientId: app }, select: { id: true } })).map(row => row.id).sort()
const codesLeft = async () =>
  (await prisma.oAuthAuthorizationCode.findMany({ where: { clientId: app }, select: { id: true } })).map(row => row.id).sort()

/** The row that dates the connection. Long dead, and kept. */
const firstGrant = (userId = me) =>
  token({ created: ago(200), expires: ago(200), refreshExpires: ago(170), revoked: ago(199), userId })

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  prisma = await connectAppPrisma()
  retention = await import('@/lib/oauth/login-record-retention')
  listConnections = (await import('@/lib/connections/list-connections')).listConnections
  const person = (name: string) => prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test` }) })
  me = (await person('me')).id
  other = (await person('other')).id
  app = (await prisma.oAuthClient.create({ data: { clientId: `${prefix}-app`, name: 'Claude Code' } })).id
})

beforeEach(async () => {
  await prisma.oAuthToken.deleteMany({ where: { clientId: app } })
  await prisma.oAuthAuthorizationCode.deleteMany({ where: { clientId: app } })
})

afterAll(async () => {
  vi.useRealTimers()
  if (!prisma) return
  await prisma.oAuthClient.deleteMany({ where: { id: app } })
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('login record retention (ADEV-1424)', () => {
  it('keeps a row whose access token is long expired but whose refresh token still works', async () => {
    const first = await firstGrant()
    const unusedForAWeek = await token({ created: ago(20), expires: ago(20), refreshExpires: ahead(10) })

    await retention.cleanupExpiredTokens(DELETE)

    expect(await tokensLeft()).toEqual([first, unusedForAWeek].sort())
  })

  it('deletes a row only once nothing in it can be used again, seven days on', async () => {
    const first = await firstGrant()
    const kept = [
      first,
      await token({ created: ago(6), expires: ago(6) }),
      await token({ created: ago(36), expires: ago(36), refreshExpires: ago(6) }),
      await token({ created: ago(9), expires: ago(9), refreshExpires: ahead(21), revoked: ago(6) }),
      // Revoked long ago, but the access token has not been expired for a week.
      await token({ created: ago(9), expires: ago(6), refreshExpires: ahead(21), revoked: ago(9) }),
    ]
    await token({ created: ago(8), expires: ago(8) })
    await token({ created: ago(40), expires: ago(40), refreshExpires: ago(8) })
    await token({ created: ago(9), expires: ago(9), refreshExpires: ahead(21), revoked: ago(8) })

    const summary = await retention.cleanupExpiredTokens(DELETE)

    expect(summary.mode).toBe('delete')
    expect(summary.deletedTokens).toBeGreaterThanOrEqual(3)
    expect(await tokensLeft()).toEqual(kept.sort())
  })

  it('keeps the "Created" date of a connected app, for each person', async () => {
    await firstGrant()
    const othersFirst = await firstGrant(other)
    await token({ created: ago(100), expires: ago(100), refreshExpires: ago(70), revoked: ago(99) })
    await token({ created: ago(1), expires: ago(1), refreshExpires: ahead(29) })
    const created = async () =>
      (await listConnections(me)).find(row => row.kind === 'authorizedApp' && row.id === app)?.createdAt
    expect(await created()).toBe(ago(200).toISOString())

    await retention.cleanupExpiredTokens(DELETE)

    expect(await created()).toBe(ago(200).toISOString())
    expect(await tokensLeft()).toHaveLength(3)
    expect(await tokensLeft()).toContain(othersFirst)
  })

  it('deletes expired and used authorization codes a day later', async () => {
    const kept = [await code(ahead(0.001)), await code(ago(0.5)), await code(ago(0.4), ago(0.5))]
    await code(ago(2))
    await code(ago(0.9), ago(1.1))

    await retention.cleanupExpiredTokens(DELETE)

    expect(await codesLeft()).toEqual(kept.sort())
  })

  it('only counts until switched on, and the count is what the switch then deletes', async () => {
    await firstGrant()
    await token({ created: ago(8), expires: ago(8) })
    await code(ago(2))

    const counted = await retention.cleanupExpiredTokens({ now: NOW, env: {} })

    expect(counted.mode).toBe('dry-run')
    expect(await tokensLeft()).toHaveLength(2)
    expect(await codesLeft()).toHaveLength(1)
    expect(await retention.cleanupExpiredTokens(DELETE)).toEqual({ ...counted, mode: 'delete' })
    expect(await tokensLeft()).toHaveLength(1)
    expect(await codesLeft()).toHaveLength(0)
  })
})
