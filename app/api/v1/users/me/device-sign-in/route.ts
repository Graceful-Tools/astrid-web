/**
 * GET/PUT /api/v1/users/me/device-sign-in — may this account approve a sign-in
 * with a short code? (ADEV-1618)
 *
 * Off for every account until its owner turns it on, and off again an hour later.
 * Changing it is session-only: an app that could switch it on would remove the
 * protection it exists to give.
 */

import { NextResponse } from 'next/server'
import { z } from 'zod'
import { withAuth } from '@/lib/api-auth-wrapper'
import { getDeviceSignInUntil, setDeviceSignIn } from '@/lib/oauth/device-authorization'

const BodySchema = z.object({ enabled: z.boolean() })

function state(until: Date | null) {
  return { enabled: until !== null, enabledUntil: until?.toISOString() ?? null }
}

export const GET = withAuth(
  { scopes: ['user:read'], tag: 'v1.users.me.device-sign-in', capability: 'integrationMcp' },
  async (_req, auth) => NextResponse.json({
    ...state(await getDeviceSignInUntil(auth.userId)),
    meta: { apiVersion: 'v1', authSource: auth.source },
  }),
)

export const PUT = withAuth(
  { scopes: ['user:write'], tag: 'v1.users.me.device-sign-in', capability: 'integrationMcp' },
  async (req, auth) => {
    if (auth.source !== 'session') {
      return NextResponse.json(
        { error: 'Changing short-code sign-in requires an interactive session' },
        { status: 403 },
      )
    }
    const body = BodySchema.safeParse(await req.json().catch(() => null))
    if (!body.success) {
      return NextResponse.json({ error: 'enabled must be true or false' }, { status: 400 })
    }
    return NextResponse.json({
      ...state(await setDeviceSignIn(auth.userId, body.data.enabled)),
      meta: { apiVersion: 'v1', authSource: auth.source },
    })
  },
)
