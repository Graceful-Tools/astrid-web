/**
 * AWTD-1393, ADEV-1728: repo scripts open the database in one place, and withScriptPrisma() uses the
 * database its caller chose and always closes it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const opened = vi.hoisted(() => [] as Array<{ url: string | undefined; end: ReturnType<typeof vi.fn> }>)
vi.mock('@/lib/prisma-adapter', () => ({
  createPgPool: (url: string | undefined) => {
    const pool = { url, end: vi.fn(async () => undefined) }
    opened.push(pool)
    return pool
  },
}))
vi.mock('@/lib/prisma8', () => ({ createPrisma8: async () => ({ orm: { public: 'the models' } }) }))

import { withScriptPrisma } from '../../scripts/lib/script-prisma'

describe('withScriptPrisma (AWTD-1393, ADEV-1728)', () => {
  beforeEach(() => {
    opened.length = 0
    vi.stubEnv('DATABASE_URL', 'postgresql://from-env/db')
  })
  afterEach(() => vi.unstubAllEnvs())

  it('connects to an explicit URL, not the environment', async () => {
    await withScriptPrisma(async () => undefined, { url: 'postgresql://example/db' })
    expect(opened.map(pool => pool.url)).toEqual(['postgresql://example/db'])
  })

  it('reads DATABASE_URL when it is called, so an env file loaded before then counts', async () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://loaded-later/db')
    await withScriptPrisma(async () => undefined)
    await withScriptPrisma(async () => undefined, { url: undefined })
    expect(opened.map(pool => pool.url)).toEqual(['postgresql://loaded-later/db', 'postgresql://loaded-later/db'])
  })

  it('refuses without a database, rather than trying one on this machine', async () => {
    vi.stubEnv('DATABASE_URL', undefined)
    const work = vi.fn()
    await expect(withScriptPrisma(work)).rejects.toThrow('DATABASE_URL is not set')
    expect(work).not.toHaveBeenCalled()
    expect(opened).toEqual([])
  })

  it('answers what the work answers, and closes the connections after it', async () => {
    const answer = await withScriptPrisma(async ({ models }) => {
      expect(opened[0].end).not.toHaveBeenCalled()
      return models
    })
    expect(answer).toBe('the models')
    expect(opened[0].end).toHaveBeenCalledOnce()
  })

  it('closes the connections when the work fails, and passes the failure on', async () => {
    await expect(withScriptPrisma(async () => { throw new Error('no such list') })).rejects.toThrow('no such list')
    expect(opened[0].end).toHaveBeenCalledOnce()
  })
})
