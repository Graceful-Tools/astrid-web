/**
 * ADEV-798: APNs device-token registration and the APNs payload/config helpers.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: vi.fn(), requireScopes: vi.fn(),
    UnauthorizedError, ForbiddenError, getDeprecationWarning: vi.fn(() => null),
  }
})

import { POST, DELETE } from '@/app/api/v1/users/me/apns-tokens/route'
import { prisma8 } from '@/tests/helpers/fake-prisma8'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { apnsConfigFromEnv, buildApnsPayload, isInvalidApnsToken } from '@/lib/apns'

const url = 'http://localhost/api/v1/users/me/apns-tokens'
const req = (method: string, body?: unknown, query = '') =>
  new NextRequest(`${url}${query}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  })
const token = 'AB'.repeat(32)

beforeEach(() => {
  vi.clearAllMocks()
  prisma8.reset()
  prisma8.answer('ApnsDeviceToken.upsert', { id: 'a1' })
  prisma8.answer('ApnsDeviceToken.updateAndCount', 1)
  vi.mocked(authenticateAPI).mockResolvedValue({ userId: 'u1', source: 'session', scopes: ['*'], clientId: null } as never)
})

describe('POST /api/v1/users/me/apns-tokens (ADEV-798)', () => {
  it('upserts on (user, token), lowercased, and reactivates', async () => {
    const res = await POST(req('POST', { token, environment: 'sandbox' }))
    expect(res.status).toBe(200)
    expect(prisma8.calls('ApnsDeviceToken.upsert')[0].args).toMatchObject([{
      conflictOn: ['userId', 'token'],
      create: { userId: 'u1', token: token.toLowerCase() },
      update: { isActive: true, environment: 'sandbox' },
    }])
  })

  it('ADEV-929: deactivates other users\' rows for the same token with the upsert', async () => {
    const res = await POST(req('POST', { token, environment: 'sandbox' }))
    expect(res.status).toBe(200)
    expect(prisma8.calls('ApnsDeviceToken.updateAndCount')).toEqual([{
      where: [{ token: token.toLowerCase(), isActive: true }, { userId: { neq: 'u1' } }],
      args: [{ isActive: false }],
      inTransaction: true,
    }])
    expect(prisma8.calls('ApnsDeviceToken.upsert')).toMatchObject([{ inTransaction: true }])
  })

  it('gets silent clears only while its app says it understands them (ADEV-1695)', async () => {
    await POST(req('POST', { token, clearsNotifications: true }))
    await POST(req('POST', { token }))
    const saving = (clearsNotifications: boolean) =>
      ({ args: [{ create: { clearsNotifications }, update: { clearsNotifications } }] })
    expect(prisma8.calls('ApnsDeviceToken.upsert')).toMatchObject([saving(true), saving(false)])
  })

  it('ADEV-1757: says whether this server can send to Apple, so the app knows who tells the person', async () => {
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
    expect(prisma8.calls('ApnsDeviceToken.upsert')).toEqual([])
  })
})

describe('DELETE /api/v1/users/me/apns-tokens (ADEV-798)', () => {
  it('deactivates only the caller\'s token', async () => {
    const res = await DELETE(req('DELETE', undefined, `?token=${token}`))
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ deactivated: 1 })
    expect(prisma8.calls('ApnsDeviceToken.updateAndCount')).toMatchObject([{
      where: [{ userId: 'u1', token: token.toLowerCase() }],
      args: [{ isActive: false }],
    }])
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
