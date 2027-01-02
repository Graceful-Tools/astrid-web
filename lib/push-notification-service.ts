import { brandIconUrl } from '@/lib/brand/icons'
// web-push 4 is ESM with named exports only; a default import is undefined.
import * as webpush from 'web-push'
import { prisma as defaultPrisma } from '@/lib/prisma'
import { decryptField } from '@/lib/field-encryption'
import type { PushNotificationPayload } from '@/types/reminder'
import { workerLabels } from '@/lib/i18n/worker-labels'
import type { ApnsDeviceToken, FcmDeviceToken, PrismaClient } from '@prisma/client'
import { createLogger } from '@/lib/logger'
import { getUserNotificationTranslator, type NotificationBellTranslator, type NotificationTranslator } from '@/lib/i18n/user-locale'
import type { Locale } from '@/lib/i18n/config'
import { notificationCopy } from '@/lib/notification-copy'
import { messagesHref } from '@/lib/messages-link'
import type { NotificationKind } from '@/lib/notifications'
import { apnsConfigFromEnv, sendApns, sendApnsClear, type ApnsConfig, type ApnsResult, type ClearPush } from '@/lib/apns'
import { fcmConfigFromEnv, sendFcm, sendFcmClear, type FcmConfig, type FcmResult } from '@/lib/fcm'

const log = createLogger('push-notification-service')


/**
 * Configure web-push from the environment, without ever throwing.
 *
 * This runs at module scope, and `next build` imports this module to collect
 * route config — so anything thrown here fails the whole build, not just push.
 * On 2026-10-25 that is exactly what happened: production's VAPID_PRIVATE_KEY
 * had been moved to a Vercel *Secret*, `vercel pull` wrote the literal string
 * `[SENSITIVE]` for it, and `setVapidDetails` rejected it with "Vapid private
 * key must be a URL safe Base 64" — taking down the production deploy over a
 * key that push notifications alone need (run 40158070370).
 *
 * The presence check could not catch it: `[SENSITIVE]` is a non-empty string,
 * so it is truthy. scripts/sanitize-pulled-env.ts now drops redacted values
 * before the build, and this is the second line of defence — a bad VAPID key
 * disables push and says so, and nothing else.
 */
export function configureWebPush(
  env: Record<string, string | undefined>
): 'configured' | 'skipped' | 'rejected' {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) return 'skipped'

  try {
    webpush.setVapidDetails(
      env.VAPID_SUBJECT || 'mailto:noreply@astrid.app',
      env.VAPID_PUBLIC_KEY,
      env.VAPID_PRIVATE_KEY
    )
    return 'configured'
  } catch (error) {
    // Never the key itself, and never rethrown.
    log.warn(
      { reason: error instanceof Error ? error.message : String(error) },
      'VAPID keys rejected — push notifications are disabled'
    )
    return 'rejected'
  }
}

configureWebPush({
  VAPID_PUBLIC_KEY: process.env.VAPID_PUBLIC_KEY,
  VAPID_PRIVATE_KEY: process.env.VAPID_PRIVATE_KEY,
  VAPID_SUBJECT: process.env.VAPID_SUBJECT,
})

export class PushNotificationService {
  private prisma: PrismaClient

  constructor(customPrisma?: PrismaClient) {
    this.prisma = customPrisma || defaultPrisma
  }

  /**
   * Send a push whose copy is written in the recipient's language (AWTD-1592):
   * `build` gets the translators for their `User.locale`, English when unknown.
   */
  async sendLocalizedNotification(
    userId: string,
    build: (t: NotificationTranslator, locale: Locale, bell: NotificationBellTranslator) => PushNotificationPayload,
  ): Promise<void> {
    const { t, locale, bell } = await getUserNotificationTranslator(this.prisma, userId)
    await this.deliver(userId, withWorkerLabels(build(t, locale, bell), t))
  }

  /**
   * Send a push as given. Its title and body are the caller's; the service
   * worker's own labels are still added in the recipient's language.
   */
  async sendNotification(userId: string, payload: PushNotificationPayload): Promise<void> {
    const { t } = await getUserNotificationTranslator(this.prisma, userId)
    await this.deliver(userId, withWorkerLabels(payload, t))
  }

  private async deliver(userId: string, payload: PushNotificationPayload): Promise<void> {
    try {
      // Get active push subscriptions for user
      const subscriptions = await this.prisma.pushSubscription.findMany({
        where: {
          userId,
          isActive: true,
        },
      })

      // Apple (ADEV-798) and Android (ADEV-1509) devices each take the pushes they ring for;
      // neither ever fails the web-push path.
      await Promise.all([
        this.deliverToApple(userId, payload).catch(err => log.error({ err }, 'APNs delivery failed')),
        this.deliverToAndroid(userId, payload).catch(err => log.error({ err }, 'FCM delivery failed')),
      ])

      if (subscriptions.length === 0) {
        log.info(`No active push subscriptions found for user ${userId}`)
        return
      }

      const promises = subscriptions.map(subscription => 
        this.sendToSubscription(subscription, payload)
      )

      await Promise.allSettled(promises)
    } catch (error) {
      log.error({ err: error }, 'Error sending push notifications:')
      throw error
    }
  }

  /**
   * Notifications were cleared somewhere (ADEV-1695): a silent push to the devices whose app says it
   * takes its own down. An older build might draw it, so it gets none. Browsers get none either:
   * web push must always show something, so an open page closes them (lib/os-notifications.ts).
   */
  async sendCleared(userId: string, cleared: ClearPush): Promise<void> {
    if (!cleared.all && cleared.taskIds.length + cleared.channelIds.length === 0) return
    const where = { userId, clearsNotifications: true as const }
    await Promise.all([
      this.toAppleDevices(where, (config, device) => sendApnsClear(config, device, cleared))
        .catch(err => log.error({ err }, 'APNs clear failed')),
      this.toAndroidDevices(where, (config, device) => sendFcmClear(config, device, cleared))
        .catch(err => log.error({ err }, 'FCM clear failed')),
    ])
  }

  private async deliverToApple(userId: string, payload: PushNotificationPayload): Promise<void> {
    // An iPhone, iPad or Mac rings only when something waits on the person's answer (ADEV-1734, Jon).
    // The rest is in the app's list, and the app rings due reminders itself.
    if (payload.data?.action !== 'waiting_on_you') return
    await this.toAppleDevices({ userId }, (config, device) => sendApns(config, device, payload))
  }

  private async toAppleDevices(
    where: { userId: string; clearsNotifications?: true },
    send: (config: ApnsConfig, device: ApnsDeviceToken) => Promise<ApnsResult>,
  ): Promise<void> {
    const config = apnsConfigFromEnv()
    if (!config) return
    const devices = await this.prisma.apnsDeviceToken.findMany({ where: { ...where, isActive: true } })
    await Promise.allSettled(
      devices.map(async device => {
        try {
          const result = await send(config, device)
          if (!result.ok && result.invalidToken) {
            await this.prisma.apnsDeviceToken.update({ where: { id: device.id }, data: { isActive: false } })
          }
        } catch (err) {
          log.error({ err }, `Failed to send APNs push to device ${device.id}`)
        }
      })
    )
  }

  private async deliverToAndroid(userId: string, payload: PushNotificationPayload): Promise<void> {
    // The Android app rings task reminders itself, and a closed app cannot drop the
    // server's copy, so the phone would show both (ADEV-1554).
    if (payload.data?.action === 'task_reminder') return
    await this.toAndroidDevices({ userId }, (config, device) => sendFcm(config, device, payload))
  }

  private async toAndroidDevices(
    where: { userId: string; clearsNotifications?: true },
    send: (config: FcmConfig, device: FcmDeviceToken) => Promise<FcmResult>,
  ): Promise<void> {
    const config = fcmConfigFromEnv()
    if (!config) return
    const devices = await this.prisma.fcmDeviceToken.findMany({ where: { ...where, isActive: true } })
    await Promise.allSettled(
      devices.map(async device => {
        try {
          const result = await send(config, device)
          if (!result.ok && result.invalidToken) {
            await this.prisma.fcmDeviceToken.update({ where: { id: device.id }, data: { isActive: false } })
          }
        } catch (err) {
          log.error({ err }, `Failed to send FCM push to device ${device.id}`)
        }
      })
    )
  }

  private async sendToSubscription(subscription: any, payload: PushNotificationPayload): Promise<void> {
    try {
      // Decrypt the encrypted keys before use
      const p256dh = decryptField(subscription.p256dh)
      const auth = decryptField(subscription.auth)

      if (!p256dh || !auth) {
        log.error(`Missing decrypted keys for subscription ${subscription.id}`)
        return
      }

      const pushSubscription = {
        endpoint: subscription.endpoint,
        keys: {
          p256dh,
          auth,
        },
      }

      await webpush.sendNotification(
        pushSubscription,
        JSON.stringify(payload),
        {
          TTL: 24 * 60 * 60, // 24 hours
          urgency: 'normal',
        }
      )

      log.info(`Push notification sent successfully to subscription ${subscription.id}`)
    } catch (error: any) {
      log.error({ err: error }, `Failed to send push notification to subscription ${subscription.id}:`)

      // Handle subscription errors
      if (error.statusCode === 410 || error.statusCode === 404) {
        // Subscription is no longer valid, deactivate it
        await this.prisma.pushSubscription.update({
          where: { id: subscription.id },
          data: { isActive: false },
        })
        log.info(`Deactivated invalid push subscription ${subscription.id}`)
      }

      throw error
    }
  }

  async sendTaskReminder(userId: string, taskData: {
    taskId: string
    title: string
    dueDateTime?: Date | null
    isOverdue?: boolean
  }): Promise<void> {
    const { taskId, title, dueDateTime, isOverdue } = taskData

    let notificationTitle = 'Task Reminder'
    let notificationBody = `${title}`

    if (isOverdue) {
      notificationTitle = 'Task Overdue'
      notificationBody = `${title} is overdue`
    } else if (dueDateTime) {
      const timeUntilDue = this.getTimeUntilDue(dueDateTime)
      if (timeUntilDue) {
        notificationBody = `${title} is due ${timeUntilDue}`
      } else {
        notificationBody = `${title} is due now`
      }
    }

    const payload: PushNotificationPayload = {
      title: notificationTitle,
      body: notificationBody,
      data: {
        taskId,
        action: 'task_reminder',
        url: `/?task=${taskId}`,
      },
      icon: brandIconUrl({ kind: 'icon', size: 192 }),
      badge: brandIconUrl({ kind: 'icon', size: 72 }),
      actions: [
        {
          action: 'open',
          title: 'View Task',
        },
        {
          action: 'snooze_15',
          title: 'Snooze 15min',
        },
        {
          action: 'complete',
          title: 'Mark Complete',
        },
      ],
    }

    await this.sendNotification(userId, payload)
  }

  async sendDailyDigest(userId: string, digestData: {
    totalTasks: number
    overdueTasks: number
    dueTodayTasks: number
    dueTomorrowTasks: number
  }): Promise<void> {
    const { totalTasks, overdueTasks, dueTodayTasks, dueTomorrowTasks } = digestData

    if (totalTasks === 0) {
      return // Don't send notification if no tasks
    }

    let title = '📅 Daily Task Digest'
    let body = `${totalTasks} tasks need attention`

    if (overdueTasks > 0) {
      title = '⚠️ Tasks Need Attention'
      body = `${overdueTasks} overdue, ${dueTodayTasks} due today`
    } else if (dueTodayTasks > 0) {
      body = `${dueTodayTasks} due today, ${dueTomorrowTasks} due tomorrow`
    }

    const payload: PushNotificationPayload = {
      title,
      body,
      data: {
        action: 'daily_digest',
        url: '/',
      },
      icon: brandIconUrl({ kind: 'icon', size: 192 }),
      badge: brandIconUrl({ kind: 'icon', size: 72 }),
      actions: [
        {
          action: 'open',
          title: 'View Tasks',
        },
        {
          action: 'dismiss',
          title: 'Dismiss',
        },
      ],
    }

    await this.sendNotification(userId, payload)
  }

  /** A comment's push, in the words its row in the app uses (ADEV-1695). */
  async sendCommentNotification(userId: string, data: {
    taskId: string
    commentId: string
    task: { title: string; identifier?: string | null }
    /** As the reader knows them (lib/notification-actor.ts). */
    commenterName: string
    content: string
    /** The kind of the recipient's row for this comment. */
    kind: NotificationKind
  }): Promise<void> {
    const { taskId, commentId, task, commenterName, content, kind } = data

    await this.sendLocalizedNotification(userId, (t, _locale, bell) => ({
      ...notificationCopy({ t, bell }, { kind, actorName: commenterName, task, comment: content }),
      data: {
        taskId,
        commentId,
        action: 'comment',
        url: `/?task=${taskId}`,
      },
      icon: brandIconUrl({ kind: 'icon', size: 192 }),
      badge: brandIconUrl({ kind: 'icon', size: 72 }),
    }))
  }

  /** A chat mention's push, in the words its row in the app uses. It opens the chat (ADEV-1701). */
  async sendChatMentionNotification(userId: string, data: {
    channelId: string
    messageId: string
    listId: string | null
    /** What the chat is called. */
    place: string | null
    senderName: string
    content: string
  }): Promise<void> {
    const { channelId, messageId, listId, place, senderName, content } = data

    await this.sendLocalizedNotification(userId, (t, _locale, bell) => ({
      ...notificationCopy({ t, bell }, { kind: 'mentioned', actorName: senderName, chat: { place, message: content } }),
      data: {
        channelId,
        messageId,
        listId,
        action: 'chat_mention',
        url: messagesHref(listId),
      },
      icon: brandIconUrl({ kind: 'icon', size: 192 }),
      badge: brandIconUrl({ kind: 'icon', size: 72 }),
    }))
  }

  private getTimeUntilDue(dueDateTime: Date): string | null {
    const due = new Date(dueDateTime)
    const now = new Date()
    const diffMs = due.getTime() - now.getTime()
    
    if (diffMs <= 0) return 'now'

    const diffMinutes = Math.floor(diffMs / (1000 * 60))
    const diffHours = Math.floor(diffMinutes / 60)
    const diffDays = Math.floor(diffHours / 24)

    if (diffDays > 0) {
      return `in ${diffDays} day${diffDays !== 1 ? 's' : ''}`
    } else if (diffHours > 0) {
      return `in ${diffHours} hour${diffHours !== 1 ? 's' : ''}`
    } else if (diffMinutes > 0) {
      return `in ${diffMinutes} minute${diffMinutes !== 1 ? 's' : ''}`
    } else {
      return 'now'
    }
  }

  // For testing - send a test notification
  async sendTestNotification(userId: string): Promise<void> {
    await this.sendLocalizedNotification(userId, (t) => ({
      title: t('push.testTitle'),
      body: t('push.testBody'),
      data: {
        action: 'test',
        url: '/',
      },
      icon: brandIconUrl({ kind: 'icon', size: 192 }),
      badge: brandIconUrl({ kind: 'icon', size: 72 }),
    }))
  }
}

/** The payload with the worker's labels added, unless the caller already set them. */
function withWorkerLabels(payload: PushNotificationPayload, t: NotificationTranslator): PushNotificationPayload {
  if (payload.data?.labels) return payload
  return { ...payload, data: { ...payload.data, labels: workerLabels(t) } }
}
