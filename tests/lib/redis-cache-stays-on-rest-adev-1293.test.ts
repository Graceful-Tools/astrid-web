// @vitest-environment node
/**
 * ADEV-1293: astrid.cc gains REDIS_URL (the TCP address of its Upstash database)
 * so realtime events can be pushed. The cache must stay on Upstash REST: a TCP
 * client per instance would spend the connections instant delivery needs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.unmock('@/lib/redis') // the shared setup mocks it
const createClient = vi.hoisted(() => vi.fn())
const restGet = vi.hoisted(() => vi.fn(async () => 'from-rest'))
vi.mock('redis', () => ({ createClient }))
vi.mock('@upstash/redis', () => ({ Redis: class { get = restGet } }))

beforeEach(() => {
  vi.resetModules()
  vi.clearAllMocks()
  vi.stubEnv('NODE_ENV', 'production')
  vi.stubEnv('REDIS_URL', 'rediss://default:pw@db.upstash.io:6379')
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://db.upstash.io')
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'token')
})
afterEach(() => vi.unstubAllEnvs())

describe('the cache with REDIS_URL beside the Upstash REST credentials (ADEV-1293)', () => {
  it('reads through REST and opens no TCP client', async () => {
    const { getRedisClient, isRedisAvailable } = await import('@/lib/redis')
    const client = await getRedisClient()
    expect(await client!.get('k')).toBe('from-rest')
    expect(await isRedisAvailable()).toBe(true)
    expect(createClient).not.toHaveBeenCalled()
  })
})
