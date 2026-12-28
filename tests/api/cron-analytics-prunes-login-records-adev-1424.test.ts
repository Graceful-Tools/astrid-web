/**
 * The nightly analytics cron prunes login records (ADEV-1424). The old cleanup
 * function had no caller at all, so the wiring is asserted here; which rows go is
 * tests/integration/postgres/login-record-retention-adev-1424.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  oAuthToken: { deleteMany: vi.fn() },
  oAuthAuthorizationCode: { count: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
}))
vi.mock('@/lib/prisma', () => ({ prisma: db }))
vi.mock('@/lib/analytics-events', () => ({ aggregateDailyStats: vi.fn(async () => undefined) }))
vi.mock('@/lib/admin-auth', () => ({ ensureInitialAdmin: vi.fn(async () => undefined) }))

const { GET } = await import('@/app/api/cron/analytics/route')
const { HISTORY_PRUNE_BATCH_SIZE } = await import('@/lib/history-retention')
const { OAUTH_PRUNE_MAX_BATCHES } = await import('@/lib/oauth/login-record-retention')

const run = async () => {
  const response = await GET({ headers: { get: () => 'Bearer shhh' } } as never)
  return { status: response.status, body: await response.json() }
}

describe('GET /api/cron/analytics prunes login records (ADEV-1424)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('CRON_SECRET', 'shhh')
    vi.stubEnv('OAUTH_TOKEN_PRUNE', undefined)
    db.$queryRaw.mockResolvedValue([{ count: 41 }])
    db.oAuthAuthorizationCode.count.mockResolvedValue(3)
    db.oAuthAuthorizationCode.findMany.mockResolvedValue([])
  })
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('counts and deletes nothing until switched on, whatever the history switch says', async () => {
    vi.stubEnv('HISTORY_RETENTION_PRUNE', 'delete')

    const { body } = await run()

    expect(body).toMatchObject({ loginRecordMode: 'dry-run', loginTokensPruned: 41, loginCodesPruned: 3 })
    expect(db.oAuthToken.deleteMany).not.toHaveBeenCalled()
    expect(db.oAuthAuthorizationCode.deleteMany).not.toHaveBeenCalled()
  })

  it('caps how much of a backlog one night deletes', async () => {
    vi.stubEnv('OAUTH_TOKEN_PRUNE', 'delete')
    db.$queryRaw.mockResolvedValue(Array.from({ length: HISTORY_PRUNE_BATCH_SIZE }, (_, i) => ({ id: `t${i}` })))
    db.oAuthToken.deleteMany.mockResolvedValue({ count: HISTORY_PRUNE_BATCH_SIZE })

    const { body } = await run()

    expect(db.oAuthToken.deleteMany).toHaveBeenCalledTimes(OAUTH_PRUNE_MAX_BATCHES)
    expect(body).toMatchObject({
      loginRecordMode: 'delete',
      loginTokensPruned: OAUTH_PRUNE_MAX_BATCHES * HISTORY_PRUNE_BATCH_SIZE,
    })
  })

  it('does not fail the job when the prune fails', async () => {
    db.$queryRaw.mockRejectedValue(new Error('boom'))

    const { status, body } = await run()

    expect(status).toBe(200)
    expect(body).toMatchObject({ success: true, loginTokensPruned: 0, loginCodesPruned: 3 })
  })
})
