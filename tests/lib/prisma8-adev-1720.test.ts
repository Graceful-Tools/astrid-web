// @vitest-environment node
/**
 * ADEV-1720: Prisma 8 beside Prisma 7. What both answer is compared on a real database in
 * tests/integration/postgres/prisma8-beside-prisma7-adev-1720.test.ts; this is the part with none.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appPgPool, POOL_MAX, POOL_WAIT_MS } from '@/lib/prisma-adapter'
import { getPrisma8 } from '@/lib/prisma8'

afterEach(() => vi.unstubAllEnvs())

describe('Prisma 8 without a database (ADEV-1720)', () => {
  it('loads during a build that has no DATABASE_URL, and refuses only when something queries', async () => {
    vi.stubEnv('DATABASE_URL', '')
    await expect(getPrisma8()).rejects.toThrow('DATABASE_URL not configured')
  })

  it('tries again after a failed start', async () => {
    vi.stubEnv('DATABASE_URL', '')
    await expect(getPrisma8()).rejects.toThrow()
    // Connects to nothing: the pool opens its first connection on the first query.
    vi.stubEnv('DATABASE_URL', 'postgresql://u@localhost:1/none')
    const db = await getPrisma8()
    expect(db.orm.public.Notification).toBeDefined()
    expect(await getPrisma8()).toBe(db)
  })
})

describe('the shared pool (ADEV-1720)', () => {
  it('is one pool of the size Prisma 7 had, with a listener for dropped connections', () => {
    const pool = appPgPool()
    expect(appPgPool()).toBe(pool)
    expect(pool.options).toMatchObject({ max: POOL_MAX, connectionTimeoutMillis: POOL_WAIT_MS })
    expect(pool.listenerCount('error')).toBeGreaterThan(0)
  })
})
