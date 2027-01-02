// @vitest-environment node
/**
 * ADEV-1720: Prisma 8 beside Prisma 7. What both answer is compared on a real database in
 * tests/integration/postgres/prisma8-beside-prisma7-adev-1720.test.ts; this is the part with none.
 */
import { createRequire } from 'node:module'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appPgPool, poolLog, POOL_MAX, POOL_WAIT_MS } from '@/lib/prisma-adapter'
import { getPrisma8 } from '@/lib/prisma8'

// The real client is the subject here; tests/setup.ts fakes it everywhere else.
vi.unmock('@/lib/prisma8')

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

/**
 * The setting reaches into a library inside Prisma 8, so an upgrade can undo it without an error:
 * by bundling its own copy, or by loading it first. If this fails after an upgrade, measure the
 * first request on a fresh server again before changing it.
 */
describe('the startup setting (ADEV-1720)', () => {
  it('is on once Prisma 8 has loaded', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://u@localhost:1/none')
    await getPrisma8()
    const { type } = await import('arktype')
    // arktype's own sign that it did not write and compile a function for a check.
    expect(type({ name: 'string' }).precompilation).toBeUndefined()
  })

  it.each(['orm-postgres', 'orm-target-postgres', 'orm-family-sql', 'orm-framework'])(
    'reaches the copy of arktype that @prisma/%s loads', name => {
      const inPrisma = createRequire(path.resolve(`node_modules/@prisma/${name}/package.json`))
      expect(inPrisma.resolve('arktype')).toBe(createRequire(import.meta.url).resolve('arktype'))
    })
})

describe('the shared pool (ADEV-1720)', () => {
  it('logs a dropped connection without the client pg attaches to the error', () => {
    const warn = vi.spyOn(poolLog, 'warn').mockImplementation(() => {})
    const dropped = Object.assign(new Error('terminated'), { code: '57P01', client: { host: 'db.internal' } })
    appPgPool().emit('error', dropped, undefined as never)
    expect(warn).toHaveBeenCalledWith({ message: 'terminated', code: '57P01' }, expect.any(String))
    warn.mockRestore()
  })

  it('is one pool of the size Prisma 7 had, with a listener for dropped connections', () => {
    const pool = appPgPool()
    expect(appPgPool()).toBe(pool)
    expect(pool.options).toMatchObject({ max: POOL_MAX, connectionTimeoutMillis: POOL_WAIT_MS })
    expect(pool.listenerCount('error')).toBeGreaterThan(0)
  })
})
