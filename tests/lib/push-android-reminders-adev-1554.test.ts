/**
 * ADEV-1554: the Android app rings task reminders from the phone, so the server
 * must not push the same reminder there a second time.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { sendWeb, sendApns, sendFcm } = vi.hoisted(() => ({
  sendWeb: vi.fn(), sendApns: vi.fn(), sendFcm: vi.fn(),
}))
vi.mock('web-push', () => ({ setVapidDetails: vi.fn(), sendNotification: sendWeb }))
vi.mock('@/lib/apns', () => ({ apnsConfigFromEnv: () => ({}), sendApns }))
vi.mock('@/lib/fcm', () => ({ fcmConfigFromEnv: () => ({}), sendFcm }))
vi.mock('@/lib/field-encryption', () => ({ decryptField: (value: string) => value }))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { PushNotificationService } from '@/lib/push-notification-service'

const service = () => new PushNotificationService({
  user: { findUnique: vi.fn().mockResolvedValue({ locale: 'en' }) },
  pushSubscription: {
    findMany: vi.fn().mockResolvedValue([{ id: 'w1', endpoint: 'https://push.example/w1', p256dh: 'p', auth: 'a' }]),
  },
  apnsDeviceToken: { findMany: vi.fn().mockResolvedValue([{ id: 'a1', token: 'apple' }]) },
  fcmDeviceToken: { findMany: vi.fn().mockResolvedValue([{ id: 'f1', token: 'android' }]) },
} as never)

const push = (data?: { action: string; url: string }) =>
  service().sendNotification('u1', { title: 'Title', body: 'Body', data } as never)

describe('task reminders are not pushed to Android (ADEV-1554)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sendWeb.mockResolvedValue(undefined)
    sendApns.mockResolvedValue({ ok: true })
    sendFcm.mockResolvedValue({ ok: true })
  })

  it('sends a task_reminder to web, not to Android', async () => {
    await push({ action: 'task_reminder', url: '/?task=t1' })
    expect(sendWeb).toHaveBeenCalledTimes(1)
    expect(sendFcm).not.toHaveBeenCalled()
  })

  it.each([
    'waiting_on_you', 'task_assigned', 'comment', 'chat_mention', 'daily_digest', 'test', undefined,
  ])('still sends %s to web and Android', async action => {
    await push(action ? { action, url: '/' } : undefined)
    expect(sendWeb).toHaveBeenCalledTimes(1)
    expect(sendFcm).toHaveBeenCalledTimes(1)
  })
})

describe('Apple devices ring only when something waits on your answer (ADEV-1734)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sendWeb.mockResolvedValue(undefined)
    sendApns.mockResolvedValue({ ok: true })
    sendFcm.mockResolvedValue({ ok: true })
  })

  it('sends waiting_on_you', async () => {
    await push({ action: 'waiting_on_you', url: '/tasks/t1' })
    expect(sendApns).toHaveBeenCalledExactlyOnceWith(
      {}, expect.objectContaining({ token: 'apple' }), expect.objectContaining({ title: 'Title', body: 'Body' }),
    )
  })

  it.each([
    'task_reminder', 'task_assigned', 'comment', 'chat_mention', 'daily_digest', 'test', undefined,
  ])('does not send %s', async action => {
    await push(action ? { action, url: '/' } : undefined)
    expect(sendWeb).toHaveBeenCalledTimes(1)
    expect(sendApns).not.toHaveBeenCalled()
  })
})
