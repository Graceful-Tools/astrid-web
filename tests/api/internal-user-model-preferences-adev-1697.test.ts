/** ADEV-1697: the internal secret is the only way into this route, and no secret means nobody. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const findUnique = vi.hoisted(() => vi.fn(async () => null))
vi.mock('@/lib/prisma', () => ({ prisma: { user: { findUnique } } }))

import { POST } from '@/app/api/internal/user-model-preferences/route'

const call = (secret?: string) =>
  POST(
    new NextRequest('https://www.example.test/api/internal/user-model-preferences', {
      method: 'POST',
      headers: secret === undefined ? {} : { 'X-Internal-Secret': secret },
      body: JSON.stringify({ userId: 'u1', service: 'claude' }),
    }),
  )

describe('POST /api/internal/user-model-preferences (ADEV-1697)', () => {
  beforeEach(() => {
    findUnique.mockClear()
    vi.stubEnv('INTERNAL_API_SECRET', 'test-secret')
  })
  afterEach(() => vi.unstubAllEnvs())

  it('answers a caller with the secret', async () => {
    expect((await call('test-secret')).status).toBe(200)
    expect(findUnique).toHaveBeenCalledOnce()
  })

  it.each([undefined, '', 'test-secreT', 'test-secret-and-more'])('refuses %j and reads nothing', async secret => {
    expect((await call(secret)).status).toBe(401)
    expect(findUnique).not.toHaveBeenCalled()
  })

  it('refuses everyone when no secret is configured', async () => {
    vi.stubEnv('INTERNAL_API_SECRET', '')
    expect((await call('')).status).toBe(401)
    expect((await call('undefined')).status).toBe(401)
    expect(findUnique).not.toHaveBeenCalled()
  })
})
