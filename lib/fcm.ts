/**
 * Firebase Cloud Messaging sender for Android (ADEV-1509): the HTTP v1 API.
 * Disabled, never throwing, until FCM_SERVICE_ACCOUNT_JSON holds a service-account key.
 */
import { SignJWT, importPKCS8 } from 'jose'
import { z } from 'zod'
import type { PushNotificationPayload } from '@/types/reminder'
import { withinClearLimit, type ClearPush } from '@/lib/apns'
import { createLogger } from '@/lib/logger'

const log = createLogger('fcm')

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const TIMEOUT_MS = 10_000

const ServiceAccount = z.object({
  project_id: z.string().min(1),
  client_email: z.string().min(1),
  private_key: z.string().min(1),
})

export interface FcmConfig {
  projectId: string
  clientEmail: string
  privateKey: string
}

export type FcmResult = { ok: true } | { ok: false; status: number; invalidToken: boolean }

export function fcmConfigFromEnv(
  env: Record<string, string | undefined> = { FCM_SERVICE_ACCOUNT_JSON: process.env.FCM_SERVICE_ACCOUNT_JSON },
): FcmConfig | null {
  const raw = env.FCM_SERVICE_ACCOUNT_JSON
  if (!raw) return null
  try {
    const account = ServiceAccount.parse(JSON.parse(raw))
    return { projectId: account.project_id, clientEmail: account.client_email, privateKey: account.private_key }
  } catch {
    // Never the value itself: it holds a private key.
    log.warn('FCM_SERVICE_ACCOUNT_JSON is not a service-account key; Android push is disabled')
    return null
  }
}

/** FCM data values must be strings. The web worker's labels mean nothing to Android. */
export function buildFcmMessage(token: string, payload: PushNotificationPayload) {
  const { labels: _labels, ...fields } = payload.data ?? {}
  const data = Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value != null).map(([key, value]) => [key, String(value)]),
  )
  return {
    token,
    notification: { title: payload.title, body: payload.body },
    data,
    android: { priority: 'HIGH' as const },
  }
}

/** Data only, so Android draws nothing and the app takes its own notifications down (ADEV-1695). */
export function buildFcmClearMessage(token: string, cleared: ClearPush) {
  const { taskIds, channelIds } = withinClearLimit(cleared)
  return {
    token,
    data: {
      action: 'notifications_cleared',
      all: String(cleared.all),
      taskIds: taskIds.join(','),
      channelIds: channelIds.join(','),
      unreadCount: String(cleared.unreadCount),
    },
    android: { priority: 'NORMAL' as const },
  }
}

/**
 * Only UNREGISTERED means this device is gone. A wrong key or payload is our
 * mistake, and must not retire every device it was tried on.
 */
export function isUnregisteredFcmToken(body: unknown): boolean {
  const details = (body as { error?: { details?: unknown } } | null)?.error?.details
  return Array.isArray(details) && details.some(detail => detail?.errorCode === 'UNREGISTERED')
}

// The promise is cached, so devices sent to together share one sign-in.
let cached: { key: string; token: Promise<string>; until: number } | null = null

/** Test seam: forget the cached access token. */
export function resetFcmAccessToken(): void {
  cached = null
}

function accessToken(config: FcmConfig): Promise<string> {
  const key = `${config.projectId}:${config.clientEmail}`
  if (cached && cached.key === key && Date.now() < cached.until) return cached.token
  // Google's access tokens last an hour; reuse for 50 minutes.
  const entry = { key, token: requestAccessToken(config), until: Date.now() + 50 * 60_000 }
  cached = entry
  entry.token.catch(() => { if (cached === entry) cached = null })
  return entry.token
}

async function requestAccessToken(config: FcmConfig): Promise<string> {
  const assertion = await new SignJWT({ scope: SCOPE })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
    .setIssuer(config.clientEmail)
    .setAudience(TOKEN_URL)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(await importPKCS8(config.privateKey, 'RS256'))
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`FCM sign-in refused: HTTP ${response.status}`)
  const { access_token: token } = (await response.json()) as { access_token?: string }
  if (!token) throw new Error('FCM sign-in returned no access token')
  return token
}

export function sendFcm(config: FcmConfig, device: { token: string }, payload: PushNotificationPayload): Promise<FcmResult> {
  return post(config, buildFcmMessage(device.token, payload))
}

export function sendFcmClear(config: FcmConfig, device: { token: string }, cleared: ClearPush): Promise<FcmResult> {
  return post(config, buildFcmClearMessage(device.token, cleared))
}

async function post(config: FcmConfig, message: object): Promise<FcmResult> {
  const bearer = await accessToken(config)
  const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(config.projectId)}/messages:send`, {
    method: 'POST',
    headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  })
  if (response.ok) return { ok: true }
  const invalidToken = isUnregisteredFcmToken(await response.json().catch(() => null))
  log.warn({ status: response.status, invalidToken }, 'FCM rejected a push')
  return { ok: false, status: response.status, invalidToken }
}
