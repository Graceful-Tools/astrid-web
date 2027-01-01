/**
 * ADEV-1509: FCM device-token registration, and the FCM leg of the push service.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { NextRequest } from 'next/server'
import { decodeJwt, exportPKCS8, generateKeyPair } from 'jose'

vi.mock('@/lib/prisma', () => ({
  prisma: { fcmDeviceToken: { upsert: vi.fn(), updateMany: vi.fn() }, $transaction: vi.fn() },
}))

vi.mock('@/lib/api-auth-middleware', () => {
  class UnauthorizedError extends Error {}
  class ForbiddenError extends Error {}
  return {
    authenticateAPI: vi.fn(), requireScopes: vi.fn(),
    UnauthorizedError, ForbiddenError, getDeprecationWarning: vi.fn(() => null),
  }
})

import { POST, DELETE } from '@/app/api/v1/users/me/fcm-tokens/route'
import { prisma } from '@/lib/prisma'
import { authenticateAPI } from '@/lib/api-auth-middleware'
import { buildFcmMessage, fcmConfigFromEnv, isUnregisteredFcmToken, resetFcmAccessToken } from '@/lib/fcm'
import { PushNotificationService } from '@/lib/push-notification-service'

const mockPrisma = vi.mocked(prisma, true)
const url = 'http://localhost/api/v1/users/me/fcm-tokens'
const req = (method: string, body?: unknown, query = '') =>
  new NextRequest(`${url}${query}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } }),
  })
// FCM tokens are case-sensitive, unlike APNs hex ones.
const token = 'fMEP0vJqS0:APA91bHqX-Yz_' + 'aB3'.repeat(30)

beforeEach(() => {
  vi.clearAllMocks()
  mockPrisma.$transaction.mockImplementation((async (ops: Promise<unknown>[]) => Promise.all(ops)) as never)
  vi.mocked(authenticateAPI).mockResolvedValue({ userId: 'u1', source: 'session', scopes: ['*'], clientId: null } as never)
})

describe('POST /api/v1/users/me/fcm-tokens (ADEV-1509)', () => {
  it('upserts on (user, token) with its case kept, and reactivates', async () => {
    mockPrisma.fcmDeviceToken.upsert.mockResolvedValue({ id: 'f1' } as never)
    const res = await POST(req('POST', { token, packageName: 'com.gracefultools.astrid' }))
    expect(res.status).toBe(200)
    const arg = mockPrisma.fcmDeviceToken.upsert.mock.calls[0][0]
    expect(arg.where).toEqual({ userId_token: { userId: 'u1', token } })
    expect(arg.update).toMatchObject({ isActive: true, packageName: 'com.gracefultools.astrid' })
  })

  it('takes the device away from whoever was signed in on it before', async () => {
    mockPrisma.fcmDeviceToken.upsert.mockResolvedValue({ id: 'f1' } as never)
    await POST(req('POST', { token }))
    expect(mockPrisma.fcmDeviceToken.updateMany).toHaveBeenCalledWith({
      where: { token, userId: { not: 'u1' }, isActive: true },
      data: { isActive: false },
    })
    expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('gets silent clears only while its app says it understands them (ADEV-1695)', async () => {
    mockPrisma.fcmDeviceToken.upsert.mockResolvedValue({ id: 'f1' } as never)
    await POST(req('POST', { token, clearsNotifications: true }))
    await POST(req('POST', { token }))
    const saved = mockPrisma.fcmDeviceToken.upsert.mock.calls.map(([arg]) => [arg.create.clearsNotifications, arg.update.clearsNotifications])
    expect(saved).toEqual([[true, true], [false, false]])
  })

  it.each([{}, { token: 'short' }, { token: `${token} with spaces` }])('rejects %j', async body => {
    expect((await POST(req('POST', body))).status).toBe(400)
    expect(mockPrisma.fcmDeviceToken.upsert).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/v1/users/me/fcm-tokens (ADEV-1509)', () => {
  it("deactivates only the caller's token", async () => {
    mockPrisma.fcmDeviceToken.updateMany.mockResolvedValue({ count: 1 } as never)
    const res = await DELETE(req('DELETE', undefined, `?token=${encodeURIComponent(token)}`))
    expect(res.status).toBe(200)
    expect(mockPrisma.fcmDeviceToken.updateMany).toHaveBeenCalledWith({
      where: { userId: 'u1', token },
      data: { isActive: false },
    })
  })

  it('requires a token', async () => {
    expect((await DELETE(req('DELETE'))).status).toBe(400)
  })
})

describe('lib/fcm (ADEV-1509)', () => {
  it('is disabled, never throwing, without a usable service account', () => {
    expect(fcmConfigFromEnv({})).toBeNull()
    // What `vercel pull` writes for a Secret.
    expect(fcmConfigFromEnv({ FCM_SERVICE_ACCOUNT_JSON: '[SENSITIVE]' })).toBeNull()
    expect(fcmConfigFromEnv({ FCM_SERVICE_ACCOUNT_JSON: 'null' })).toBeNull()
    expect(fcmConfigFromEnv({ FCM_SERVICE_ACCOUNT_JSON: '{"project_id":"p"}' })).toBeNull()
  })

  it('sends string data only, without the web worker labels', () => {
    const message = buildFcmMessage('tok', {
      title: 'Claude is waiting on you',
      body: 'Which one?',
      data: { action: 'waiting_on_you', taskId: 't1', url: '/?task=t1', completesWithoutAsking: true, commentId: undefined, labels: {} as never },
    })
    expect(message).toEqual({
      token: 'tok',
      notification: { title: 'Claude is waiting on you', body: 'Which one?' },
      data: { action: 'waiting_on_you', taskId: 't1', url: '/?task=t1', completesWithoutAsking: 'true' },
      android: { priority: 'HIGH' },
    })
  })

  it('calls a token dead only when FCM says UNREGISTERED', () => {
    const error = (errorCode: string) => ({ error: { details: [{ errorCode }] } })
    expect(isUnregisteredFcmToken(error('UNREGISTERED'))).toBe(true)
    // Our key or payload being wrong must not retire everyone's devices.
    expect(isUnregisteredFcmToken(error('SENDER_ID_MISMATCH'))).toBe(false)
    expect(isUnregisteredFcmToken(error('INVALID_ARGUMENT'))).toBe(false)
    expect(isUnregisteredFcmToken({ error: { status: 'NOT_FOUND' } })).toBe(false)
    expect(isUnregisteredFcmToken(null)).toBe(false)
  })
})

describe('PushNotificationService sends to Android (ADEV-1509)', () => {
  const update = vi.fn()
  const findDevices = vi.fn()
  const fetchMock = vi.fn()
  let serviceAccount = ''

  const service = () => new PushNotificationService({
    user: { findUnique: vi.fn().mockResolvedValue({ locale: 'en' }) },
    pushSubscription: { findMany: vi.fn().mockResolvedValue([]) },
    apnsDeviceToken: { findMany: vi.fn().mockResolvedValue([]) },
    fcmDeviceToken: { findMany: findDevices, update },
  } as never)
  const push = () => service().sendNotification('u1', {
    title: 'Claude is waiting on you', body: 'Which one?', data: { action: 'waiting_on_you', taskId: 't1', url: '/?task=t1' },
  })
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
  const sends = () => fetchMock.mock.calls.filter(([to]) => String(to).includes('messages:send'))

  beforeAll(async () => {
    const { privateKey } = await generateKeyPair('RS256', { extractable: true })
    serviceAccount = JSON.stringify({
      project_id: 'astrid-test', client_email: 'push@astrid-test.example', private_key: await exportPKCS8(privateKey),
    })
  })

  beforeEach(() => {
    resetFcmAccessToken()
    vi.stubEnv('FCM_SERVICE_ACCOUNT_JSON', serviceAccount)
    vi.stubGlobal('fetch', fetchMock)
    fetchMock.mockReset()
    findDevices.mockResolvedValue([{ id: 'd1', token: 'tok1' }, { id: 'd2', token: 'tok2' }])
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('signs in once and sends to every active device', async () => {
    fetchMock.mockImplementation(async (to: string) =>
      to.includes('messages:send') ? json(200, { name: 'm' }) : json(200, { access_token: 'at', expires_in: 3600 }))
    await push()

    const signIns = fetchMock.mock.calls.filter(([to]) => !String(to).includes('messages:send'))
    expect(signIns).toHaveLength(1)
    const claims = decodeJwt(new URLSearchParams(String(signIns[0][1].body)).get('assertion')!)
    expect(claims).toMatchObject({
      iss: 'push@astrid-test.example',
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
    })

    expect(sends().map(([, init]) => JSON.parse(init.body).message.token)).toEqual(['tok1', 'tok2'])
    const [to, init] = sends()[0]
    expect(to).toBe('https://fcm.googleapis.com/v1/projects/astrid-test/messages:send')
    expect(init.headers.authorization).toBe('Bearer at')
    expect(JSON.parse(init.body).message.data).toEqual({ action: 'waiting_on_you', taskId: 't1', url: '/?task=t1' })
    expect(update).not.toHaveBeenCalled()
  })

  it('retires an unregistered device and still reaches the other', async () => {
    fetchMock.mockImplementation(async (to: string, init: { body: string }) => {
      if (!to.includes('messages:send')) return json(200, { access_token: 'at', expires_in: 3600 })
      return JSON.parse(init.body).message.token === 'tok1'
        ? json(404, { error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } })
        : json(200, { name: 'm' })
    })
    await push()
    expect(sends()).toHaveLength(2)
    expect(update).toHaveBeenCalledExactlyOnceWith({ where: { id: 'd1' }, data: { isActive: false } })
  })

  it('never fails the push, or retires a device, when Google refuses the key', async () => {
    fetchMock.mockImplementation(async () => json(401, { error: 'invalid_grant' }))
    await expect(push()).resolves.toBeUndefined()
    expect(update).not.toHaveBeenCalled()
  })

  it('touches neither the network nor the table without a key', async () => {
    vi.stubEnv('FCM_SERVICE_ACCOUNT_JSON', '')
    await push()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(findDevices).not.toHaveBeenCalled()
  })
})
