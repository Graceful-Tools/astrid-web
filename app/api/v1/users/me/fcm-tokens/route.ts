/**
 * POST/DELETE /api/v1/users/me/fcm-tokens (ADEV-1509)
 *
 * The Android app registers its FCM device token here so waiting-on-you (and
 * every other) push reaches it. POST upserts on (user, token) and reactivates;
 * DELETE (?token=) deactivates, scoped to the caller. Apple's is apns-tokens.
 */
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { withAuth } from '@/lib/api-auth-wrapper'
import { registerFcmToken, deactivateFcmToken } from '@/lib/fcm-tokens'
import { createLogger } from '@/lib/logger'

const log = createLogger('v1.users.me.fcm-tokens')

const Body = z.object({
  token: z.string().regex(/^[A-Za-z0-9:_-]{32,1024}$/, 'token must be an FCM registration token'),
  packageName: z.string().min(1).max(200).optional(),
  clearsNotifications: z.boolean().optional(),
})

export const POST = withAuth(
  { scopes: ['user:write'], tag: 'v1.users.me.fcm-tokens' },
  async (req, auth) => {
    try {
      const data = Body.parse(await req.json().catch(() => ({})))
      const row = await registerFcmToken(auth.userId, data)
      return NextResponse.json({ id: row.id, meta: { apiVersion: 'v1' as const, authSource: auth.source } })
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json({ error: 'Invalid request data', details: error.issues }, { status: 400 })
      }
      log.error({ err: error }, 'Error saving FCM token')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)

export const DELETE = withAuth(
  { scopes: ['user:write'], tag: 'v1.users.me.fcm-tokens' },
  async (req, auth) => {
    try {
      const token = new URL(req.url).searchParams.get('token')
      if (!token) return NextResponse.json({ error: 'token is required' }, { status: 400 })
      const result = await deactivateFcmToken(auth.userId, token)
      return NextResponse.json({ deactivated: result.count, meta: { apiVersion: 'v1' as const, authSource: auth.source } })
    } catch (error) {
      log.error({ err: error }, 'Error deactivating FCM token')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)
