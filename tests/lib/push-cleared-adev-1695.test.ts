/**
 * ADEV-1695: clearing notifications on one device takes them down on the others, by a silent push.
 * Only an app that says it understands one gets it: an older build could draw it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { sendApnsClear, sendFcmClear, sendWeb } = vi.hoisted(() => ({
  sendApnsClear: vi.fn(async () => ({ ok: true })), sendFcmClear: vi.fn(async () => ({ ok: true })), sendWeb: vi.fn(),
}))
vi.mock('web-push', () => ({ setVapidDetails: vi.fn(), sendNotification: sendWeb }))
vi.mock('@/lib/apns', async () => ({
  ...(await vi.importActual<typeof import('@/lib/apns')>('@/lib/apns')), apnsConfigFromEnv: () => ({}), sendApnsClear,
}))
vi.mock('@/lib/fcm', async () => ({
  ...(await vi.importActual<typeof import('@/lib/fcm')>('@/lib/fcm')), fcmConfigFromEnv: () => ({}), sendFcmClear,
}))
vi.mock('@/lib/prisma', () => ({ prisma: {} }))

import { buildApnsClearPayload, MAX_CLEARED_IDS } from '@/lib/apns'
import { buildFcmClearMessage } from '@/lib/fcm'
import { PushNotificationService } from '@/lib/push-notification-service'

const cleared = { all: false, taskIds: ['t1', 't2'], channelIds: ['c1'], unreadCount: 3 }

describe('the silent push that clears notifications (ADEV-1695)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('goes only to devices that registered for it, and never to a browser', async () => {
    const apple = vi.fn().mockResolvedValue([{ id: 'a1', token: 'apple' }])
    const android = vi.fn().mockResolvedValue([{ id: 'f1', token: 'android' }])
    const service = new PushNotificationService({
      apnsDeviceToken: { findMany: apple }, fcmDeviceToken: { findMany: android },
    } as never)

    await service.sendCleared('u1', cleared)

    const where = { where: { userId: 'u1', clearsNotifications: true, isActive: true } }
    expect(apple).toHaveBeenCalledExactlyOnceWith(where)
    expect(android).toHaveBeenCalledExactlyOnceWith(where)
    expect(sendApnsClear).toHaveBeenCalledExactlyOnceWith({}, expect.objectContaining({ token: 'apple' }), cleared)
    expect(sendFcmClear).toHaveBeenCalledExactlyOnceWith({}, expect.objectContaining({ token: 'android' }), cleared)
    expect(sendWeb).not.toHaveBeenCalled()

    await service.sendCleared('u1', { all: false, taskIds: [], channelIds: [], unreadCount: 3 })
    expect(apple).toHaveBeenCalledTimes(1)
    await service.sendCleared('u1', { all: false, taskIds: [], channelIds: ['c1'], unreadCount: 3 })
    expect(apple).toHaveBeenCalledTimes(2)
  })

  it('draws nothing: no alert, sound or notification in either payload', () => {
    expect(buildApnsClearPayload(cleared)).toEqual({
      action: 'notifications_cleared', all: false, taskIds: ['t1', 't2'], channelIds: ['c1'], unreadCount: 3, aps: { 'content-available': 1 },
    })
    // FCM data values must be strings.
    expect(buildFcmClearMessage('tok', cleared)).toEqual({
      token: 'tok',
      data: { action: 'notifications_cleared', all: 'false', taskIds: 't1,t2', channelIds: 'c1', unreadCount: '3' },
      android: { priority: 'NORMAL' },
    })
  })

  it("stays under APNs' 4 KB however many tasks and chats were cleared", () => {
    const ids = Array.from({ length: 200 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`)
    for (const taskIds of [ids, ids.slice(0, 30)]) {
      const payload = buildApnsClearPayload({ all: false, taskIds, channelIds: ids, unreadCount: 0 })
      expect([...payload.taskIds as string[], ...payload.channelIds as string[]]).toHaveLength(MAX_CLEARED_IDS)
      expect(JSON.stringify(payload).length).toBeLessThan(4096)
    }
  })
})
