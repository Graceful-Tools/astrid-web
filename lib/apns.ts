/**
 * Apple Push Notification service sender (ADEV-798): token-based (.p8) auth over HTTP/2.
 * Disabled, never throwing, until APNS_KEY_P8/KEY_ID/TEAM_ID/BUNDLE_ID are all set.
 */
import http2 from 'node:http2'
import { SignJWT, importPKCS8 } from 'jose'
import type { PushNotificationPayload } from '@/types/reminder'
import { createLogger } from '@/lib/logger'

const log = createLogger('apns')

export interface ApnsConfig {
  keyP8: string
  keyId: string
  teamId: string
  bundleId: string
}

export type ApnsResult = { ok: true } | { ok: false; status: number; reason: string; invalidToken: boolean }

export function apnsConfigFromEnv(
  env: Record<string, string | undefined> = {
    APNS_KEY_P8: process.env.APNS_KEY_P8,
    APNS_KEY_ID: process.env.APNS_KEY_ID,
    APNS_TEAM_ID: process.env.APNS_TEAM_ID,
    APNS_BUNDLE_ID: process.env.APNS_BUNDLE_ID,
  },
): ApnsConfig | null {
  const { APNS_KEY_P8, APNS_KEY_ID, APNS_TEAM_ID, APNS_BUNDLE_ID } = env
  if (!APNS_KEY_P8 || !APNS_KEY_ID || !APNS_TEAM_ID || !APNS_BUNDLE_ID) return null
  return { keyP8: APNS_KEY_P8.replace(/\\n/g, '\n'), keyId: APNS_KEY_ID, teamId: APNS_TEAM_ID, bundleId: APNS_BUNDLE_ID }
}

/** The aps body: title, first-line body, and the data keys (taskId …) at the top level. */
export function buildApnsPayload(payload: PushNotificationPayload): Record<string, unknown> {
  return {
    ...(payload.data ?? {}),
    aps: { alert: { title: payload.title, body: payload.body }, sound: 'default' },
  }
}

/** What a silent push tells an app to take down: docs/API_CONTRACT.md, Notification Endpoints (ADEV-1695). */
export interface ClearPush {
  all: boolean
  taskIds: string[]
  channelIds: string[]
  unreadCount: number
}

/**
 * Tasks and chats together: APNs allows 4 KB and an id is 36 characters. Past this, the app catches
 * up when it next reads the list.
 */
export const MAX_CLEARED_IDS = 50

export function withinClearLimit({ taskIds, channelIds }: ClearPush): Pick<ClearPush, 'taskIds' | 'channelIds'> {
  const tasks = taskIds.slice(0, MAX_CLEARED_IDS)
  return { taskIds: tasks, channelIds: channelIds.slice(0, MAX_CLEARED_IDS - tasks.length) }
}

export function buildApnsClearPayload(cleared: ClearPush): Record<string, unknown> {
  return {
    action: 'notifications_cleared',
    all: cleared.all,
    ...withinClearLimit(cleared),
    unreadCount: cleared.unreadCount,
    aps: { 'content-available': 1 },
  }
}

/** APNs says the token is dead: unregistered (410) or malformed/wrong-environment (400). */
export function isInvalidApnsToken(status: number, reason: string): boolean {
  return status === 410 || (status === 400 && (reason === 'BadDeviceToken' || reason === 'DeviceTokenNotForTopic'))
}

// APNs wants a provider token refreshed between 20 and 60 minutes; reuse for 40.
let cached: { key: string; jwt: string; at: number } | null = null

async function providerToken(config: ApnsConfig): Promise<string> {
  const cacheKey = `${config.teamId}:${config.keyId}`
  if (cached && cached.key === cacheKey && Date.now() - cached.at < 40 * 60_000) return cached.jwt
  const key = await importPKCS8(config.keyP8, 'ES256')
  const jwt = await new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: config.keyId })
    .setIssuer(config.teamId)
    .setIssuedAt()
    .sign(key)
  cached = { key: cacheKey, jwt, at: Date.now() }
  return jwt
}

type ApnsTarget = { token: string; environment: string; bundleId?: string | null }

export function sendApns(config: ApnsConfig, device: ApnsTarget, payload: PushNotificationPayload): Promise<ApnsResult> {
  return post(config, device, buildApnsPayload(payload), { 'apns-push-type': 'alert', 'apns-priority': '10' })
}

/** Silent: APNs refuses a background push at any priority but 5. */
export function sendApnsClear(config: ApnsConfig, device: ApnsTarget, cleared: ClearPush): Promise<ApnsResult> {
  return post(config, device, buildApnsClearPayload(cleared), { 'apns-push-type': 'background', 'apns-priority': '5' })
}

async function post(
  config: ApnsConfig,
  device: ApnsTarget,
  payload: Record<string, unknown>,
  kind: { 'apns-push-type': string; 'apns-priority': string },
): Promise<ApnsResult> {
  const jwt = await providerToken(config)
  const host = device.environment === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com'
  const body = JSON.stringify(payload)

  return new Promise<ApnsResult>((resolve, reject) => {
    const client = http2.connect(host)
    client.on('error', err => { client.close(); reject(err) })
    const req = client.request({
      ':method': 'POST',
      ':path': `/3/device/${device.token}`,
      authorization: `bearer ${jwt}`,
      'apns-topic': device.bundleId || config.bundleId,
      ...kind,
    })
    req.setTimeout(10_000, () => req.close(http2.constants.NGHTTP2_CANCEL))
    let status = 0
    let text = ''
    req.on('response', headers => { status = Number(headers[':status']) })
    req.setEncoding('utf8')
    req.on('data', chunk => { text += chunk })
    req.on('error', err => { client.close(); reject(err) })
    req.on('close', () => {
      client.close()
      if (status === 200) return resolve({ ok: true })
      let reason = 'unknown'
      try { reason = JSON.parse(text).reason ?? reason } catch { /* no body */ }
      log.warn({ status, reason }, 'APNs rejected a push')
      resolve({ ok: false, status, reason, invalidToken: isInvalidApnsToken(status, reason) })
    })
    req.end(body)
  })
}
