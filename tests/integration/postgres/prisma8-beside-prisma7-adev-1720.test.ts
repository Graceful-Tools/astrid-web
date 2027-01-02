import type { PrismaClient } from '@prisma/client'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildUserCreate } from '@/tests/fixtures/prisma'
import { cleanupPrefix, connectAppPrisma, runPrefix } from './support/db'

/**
 * ADEV-1720: Prisma 8 runs beside Prisma 7 on one pool. Real rows, because the point is that both
 * clients give the same answer to the same question.
 */
const prefix = runPrefix('prisma8')

let prisma: PrismaClient
let countUnreadNotifications: typeof import('@/lib/unread-notifications').countUnreadNotifications
let pool: import('pg').Pool
let POOL_MAX: number

const person = (name: string) =>
  prisma.user.create({ data: buildUserCreate({ email: `${prefix}-${name}@example.test` }) })
const notify = (userId: string, count: number, readAt: Date | null = null) =>
  prisma.notification.createMany({ data: Array.from({ length: count }, () => ({ userId, kind: 'commented', readAt })) })
const prisma7Count = (userId: string) => prisma.notification.count({ where: { userId, readAt: null } })

beforeAll(async () => {
  prisma = await connectAppPrisma()
  countUnreadNotifications = (await import('@/lib/unread-notifications')).countUnreadNotifications
  const adapter = await import('@/lib/prisma-adapter')
  pool = adapter.appPgPool()
  POOL_MAX = adapter.POOL_MAX
}, 60_000)

afterAll(async () => {
  if (!prisma) return
  await cleanupPrefix(prisma, prefix)
  await prisma.$disconnect()
})

describe('the unread count on Prisma 8 (ADEV-1720)', () => {
  it("counts a person's unread rows only, exactly as Prisma 7 does", async () => {
    const [me, other, nobody] = [await person('me'), await person('other'), await person('nobody')]
    await notify(me.id, 3)
    await notify(me.id, 2, new Date())
    await notify(other.id, 4)

    for (const [user, expected] of [[me, 3], [other, 4], [nobody, 0]] as const) {
      const count = await countUnreadNotifications(user.id)
      expect(count).toBe(expected)
      expect(count).toBe(await prisma7Count(user.id))
    }
    expect(await countUnreadNotifications('no-such-user')).toBe(0)
  })

  it('sees what Prisma 7 has just written', async () => {
    const me = await person('writes')
    await notify(me.id, 2)
    expect(await countUnreadNotifications(me.id)).toBe(2)
    await prisma.notification.updateMany({ where: { userId: me.id }, data: { readAt: new Date() } })
    expect(await countUnreadNotifications(me.id)).toBe(0)
  })

  it('shares one pool, so both clients at once stay within its size', async () => {
    const me = await person('pool')
    await Promise.all(Array.from({ length: POOL_MAX * 4 }, (_, i) =>
      i % 2 ? prisma7Count(me.id) : countUnreadNotifications(me.id)))
    expect(pool.totalCount).toBeGreaterThan(0)
    expect(pool.totalCount).toBeLessThanOrEqual(POOL_MAX)

    // Every connection this process opened is one of the pool's: neither client has a pool of its own.
    const [{ open }] = await prisma.$queryRaw<Array<{ open: number }>>`
      SELECT count(*)::int AS open FROM pg_stat_activity
      WHERE datname = current_database() AND backend_type = 'client backend'
    `
    expect(open).toBe(pool.totalCount)
  })

  it('keeps working after Prisma 7 disconnects', async () => {
    const me = await person('disconnect')
    await notify(me.id, 1)
    await prisma.$disconnect()
    expect(await countUnreadNotifications(me.id)).toBe(1)
    expect(await prisma7Count(me.id)).toBe(1)
  })
})
