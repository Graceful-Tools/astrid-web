/**
 * POST/DELETE /api/v1/users/me/apns-tokens (ADEV-798)
 *
 * The Apple apps register their APNs device token here so waiting-on-you
 * pushes, and only those (ADEV-1734), reach them. POST upserts on (user, token) and
 * reactivates; DELETE (?token=) deactivates, scoped to the caller.
 */
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { withAuth } from '@/lib/api-auth-wrapper'
import { apnsConfigFromEnv } from '@/lib/apns'
import { registerApnsToken, deactivateApnsToken } from '@/lib/apns-tokens'
import { createLogger } from '@/lib/logger'

const log = createLogger('v1.users.me.apns-tokens')

const Body = z.object({
  token: z.string().regex(/^[0-9a-fA-F]{32,200}$/, 'token must be the hex APNs device token'),
  environment: z.enum(['production', 'sandbox']).default('production'),
  platform: z.enum(['ios', 'macos']).default('ios'),
  bundleId: z.string().min(1).max(200).optional(),
  clearsNotifications: z.boolean().optional(),
})

export const POST = withAuth(
  { scopes: ['user:write'], tag: 'v1.users.me.apns-tokens' },
  async (req, auth) => {
    try {
      const data = Body.parse(await req.json().catch(() => ({})))
      const row = await registerApnsToken(auth.userId, data)
      // The app posts its own notification until this server can send one (ADEV-1757).
      const delivers = apnsConfigFromEnv() !== null
      return NextResponse.json({ id: row.id, delivers, meta:{ apiVersion: 'v1' as const, authSource: auth.source } })
    } catch (error) {
      if (error instanceof z.ZodError) {
        return NextResponse.json({ error: 'Invalid request data', details: error.issues }, { status: 400 })
      }
      log.error({ err: error }, 'Error saving APNs token')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)

export const DELETE = withAuth(
  { scopes: ['user:write'], tag: 'v1.users.me.apns-tokens' },
  async (req, auth) => {
    try {
      const token = new URL(req.url).searchParams.get('token')?.toLowerCase()
      if (!token) return NextResponse.json({ error: 'token is required' }, { status: 400 })
      const result = await deactivateApnsToken(auth.userId, token)
      return NextResponse.json({ deactivated: result.count, meta: { apiVersion: 'v1' as const, authSource: auth.source } })
    } catch (error) {
      log.error({ err: error }, 'Error deactivating APNs token')
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
    }
  }
)
