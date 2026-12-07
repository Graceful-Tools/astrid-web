/**
 * ADEV-402: rotating a client secret keeps the client and lets the old secret
 * work only inside an overlap window. Revoke (isActive=false) stays immediate.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

type Row = Record<string, any>

const db = vi.hoisted(() => ({ row: {} as Record<string, any> }))

vi.mock('@/lib/prisma', () => ({
  prisma: {
    oAuthClient: {
      findFirst: async () => db.row,
      findUnique: async () => (db.row.isActive ? { ...db.row, user: null } : null),
      update: async ({ data }: { data: Row }) => {
        db.row = { ...db.row, ...data }
        return db.row
      },
    },
  },
}))

import { regenerateClientSecret, rotateClientSecret, validateOAuthClient } from '@/lib/oauth/oauth-client-manager'
import { hashClientSecret } from '@/lib/oauth/oauth-token-manager'

const OLD = 'old-secret'

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-11-28T12:00:00Z'))
  db.row = {
    id: 'row-1',
    clientId: 'astrid_client_abc',
    userId: 'user-1',
    clientSecret: hashClientSecret(OLD),
    tokenEndpointAuthMethod: 'client_secret_post',
    scopes: ['tasks:read'],
    isActive: true,
    previousClientSecret: null,
    previousSecretExpiresAt: null,
  }
})
afterEach(() => vi.useRealTimers())

describe('ADEV-402 rotateClientSecret', () => {
  it('keeps the client id and scopes and records who rotated', async () => {
    const r = await rotateClientSecret('astrid_client_abc', 'user-1')
    expect(r.clientId).toBe('astrid_client_abc')
    expect(db.row.scopes).toEqual(['tasks:read'])
    expect(db.row.secretRotatedById).toBe('user-1')
    expect(db.row.secretRotatedAt).toEqual(new Date('2026-11-28T12:00:00Z'))
    expect(await validateOAuthClient('astrid_client_abc', r.clientSecret)).not.toBeNull()
  })

  it('accepts the old secret only inside the overlap window', async () => {
    await rotateClientSecret('astrid_client_abc', 'user-1')
    expect(await validateOAuthClient('astrid_client_abc', OLD)).not.toBeNull()
    vi.setSystemTime(new Date('2026-11-29T12:00:01Z'))
    expect(await validateOAuthClient('astrid_client_abc', OLD)).toBeNull()
  })

  it('overlapHours: 0 revokes the old secret now', async () => {
    const r = await rotateClientSecret('astrid_client_abc', 'user-1', { overlapHours: 0 })
    expect(r.previousSecretExpiresAt).toBeNull()
    expect(await validateOAuthClient('astrid_client_abc', OLD)).toBeNull()
  })

  it('rejects an out-of-range overlap', async () => {
    await expect(
      rotateClientSecret('astrid_client_abc', 'user-1', { overlapHours: -1 }),
    ).rejects.toMatchObject({ reason: 'bad_overlap' })
  })

  it('refuses a revoked client', async () => {
    db.row.isActive = false
    await expect(rotateClientSecret('astrid_client_abc', 'user-1')).rejects.toThrow(/not found/)
  })

  it('revoke still deactivates immediately, even inside the window', async () => {
    await rotateClientSecret('astrid_client_abc', 'user-1')
    db.row.isActive = false
    expect(await validateOAuthClient('astrid_client_abc', OLD)).toBeNull()
  })
})

describe('ADEV-657 regenerateClientSecret', () => {
  it('kills the overlap secret left by an earlier rotate-with-overlap', async () => {
    await rotateClientSecret('astrid_client_abc', 'user-1')
    expect(await validateOAuthClient('astrid_client_abc', OLD)).not.toBeNull()
    const fresh = await regenerateClientSecret('astrid_client_abc', 'user-1')
    expect(await validateOAuthClient('astrid_client_abc', OLD)).toBeNull()
    expect(await validateOAuthClient('astrid_client_abc', fresh)).not.toBeNull()
  })
})
