/**
 * ADEV-798: APNs device-token registration and the APNs payload/config helpers.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/prisma', () => ({
  prisma: { apnsDeviceToken: { upsert: vi.fn(), updateMany: vi.fn() }, $transaction: vi.fn() },
}))

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: vi.fn(), requireScopes: vi.fn(),
    UnauthorizedError, ForbiddenError, getDeprecationWarning: vi.fn(() => null),
  }
})

import { POST, DELETE } from '@/app/api/v1/users/me/apns-tokens/route'
import { prisma } from '@/lib/prisma'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { apnsConfigFromEnv, buildApnsPayload, isInvalidApnsToken } from '@/lib/apns'

const mockPrisma = vi.mocked(prisma, true)
const url = 'http://localhost/api/v1/users/me/apns-tokens'
const req = (method: string, body?: unknown, query = '') =>
  new NextRequest(`${url}${query}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  })
const token = 'AB'.repeat(32)

beforeEach(() => {
  vi.clearAllMocks()
  mockPrisma.$transaction.mockImplementation((async (ops: Promise<unknown>[]) => Promise.all(ops)) as never)
  vi.mocked(authenticateAPI).mockResolvedValue({ userId: 'u1', source: 'session', scopes: ['*'], clientId: null } as never)
})

describe('POST /api/v1/users/me/apns-tokens (ADEV-798)', () => {
  it('upserts on (user, token), lowercased, and reactivates', async () => {
    mockPrisma.apnsDeviceToken.upsert.mockResolvedValue({ id: 'a1' } as never)
    const res = await POST(req('POST', { token, environment: 'sandbox' }))
    expect(res.status).toBe(200)
    const arg = mockPrisma.apnsDeviceToken.upsert.mock.calls[0][0]
    expect(arg.where).toEqual({ userId_token: { userId: 'u1', token: token.toLowerCase() } })
    expect(arg.update).toMatchObject({ isActive: true, environment: 'sandbox' })
  })

  it('ADEV-929: deactivates other users\' rows for the same token with the upsert', async () => {
    mockPrisma.apnsDeviceToken.updateMany.mockResolvedValue({ count: 1 } as never)
    mockPrisma.apnsDeviceToken.upsert.mockResolvedValue({ id: 'a1' } as never)
    const res = await POST(req('POST', { token, environment: 'sandbox' }))
    expect(res.status).toBe(200)
    expect(mockPrisma.apnsDeviceToken.updateMany).toHaveBeenCalledWith({
      where: { token: token.toLowerCase(), userId: { not: 'u1' }, isActive: true },
      data: { isActive: false },
    })
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('gets silent clears only while its app says it understands them (ADEV-1695)', async () => {
    mockPrisma.apnsDeviceToken.upsert.mockResolvedValue({ id: 'a1' } as never)
    await POST(req('POST', { token, clearsNotifications: true }))
    await POST(req('POST', { token }))
    const saved = mockPrisma.apnsDeviceToken.upsert.mock.calls.map(([arg]) => [arg.create.clearsNotifications, arg.update.clearsNotifications])
    expect(saved).toEqual([[true, true], [false, false]])
  })

  it('ADEV-1757: says whether this server can send to Apple, so the app knows who tells the person', async () => {
    mockPrisma.apnsDeviceToken.upsert.mockResolvedValue({ id: 'a1' } as never)
    const names = ['APNS_KEY_P8', 'APNS_KEY_ID', 'APNS_TEAM_ID', 'APNS_BUNDLE_ID']
    try {
      for (const name of names) vi.stubEnv(name, 'set')
      expect((await (await POST(req('POST', { token }))).json()).delivers).toBe(true)
      vi.stubEnv('APNS_KEY_ID', '')
      expect((await (await POST(req('POST', { token }))).json()).delivers).toBe(false)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('rejects a non-hex token', async () => {
    const res = await POST(req('POST', { token: 'not a token' }))
    expect(res.status).toBe(400)
    expect(mockPrisma.apnsDeviceToken.upsert).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/v1/users/me/apns-tokens (ADEV-798)', () => {
  it('deactivates only the caller\'s token', async () => {
    mockPrisma.apnsDeviceToken.updateMany.mockResolvedValue({ count: 1 } as never)
    const res = await DELETE(req('DELETE', undefined, `?token=${token}`))
    expect(res.status).toBe(200)
    expect(mockPrisma.apnsDeviceToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', token: token.toLowerCase() },
      data: { isActive: false },
    })
  })

  it('requires a token', async () => {
    expect((await DELETE(req('DELETE'))).status).toBe(400)
  })
})

describe('lib/apns (ADEV-798)', () => {
  it('is disabled until all four env vars are set', () => {
    expect(apnsConfigFromEnv({ APNS_KEY_P8: 'k', APNS_KEY_ID: 'i', APNS_TEAM_ID: 't' })).toBeNull()
    expect(apnsConfigFromEnv({ APNS_KEY_P8: 'a\\nb', APNS_KEY_ID: 'i', APNS_TEAM_ID: 't', APNS_BUNDLE_ID: 'b' }))
      .toMatchObject({ keyP8: 'a\nb' })
  })

  it('puts title/body in aps and task data at the top level', () => {
    expect(buildApnsPayload({ title: 'Claude is waiting on you', body: 'Which one?', data: { taskId: 't1' } } as never))
      .toEqual({ taskId: 't1', aps: { alert: { title: 'Claude is waiting on you', body: 'Which one?' }, sound: 'default' } })
  })

  it('treats 410 and BadDeviceToken as dead tokens, not 500s', () => {
    expect(isInvalidApnsToken(410, 'Unregistered')).toBe(true)
    expect(isInvalidApnsToken(400, 'BadDeviceToken')).toBe(true)
    expect(isInvalidApnsToken(500, 'InternalServerError')).toBe(false)
  })
})
