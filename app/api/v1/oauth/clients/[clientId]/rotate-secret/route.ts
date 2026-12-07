/**
 * Rotate OAuth Client Secret (ADEV-402)
 *
 * POST /api/v1/oauth/clients/:clientId/rotate-secret
 * Body (optional): { overlapHours?: number } — 0 revokes the old secret now.
 * A non-session caller (the client rotating itself) must also send its current
 * `client_secret` (ADEV-657).
 */

import { NextResponse } from 'next/server'
import { getOAuthClient, rotateClientSecret, SecretRotationError, validateOAuthClient } from '@/lib/oauth/oauth-client-manager'
import { withAuth } from '@/lib/api-auth-wrapper'

type RouteContext = { params: Promise<{ clientId: string }> }

export const POST = withAuth<RouteContext>(
  { tag: 'v1.oauth.clients.rotate-secret' },
  async (req, auth, { params }) => {
    const { clientId } = await params

    // AWTD-1539: a leaked narrow token must not mint a broader client's secret.
    // Automation may rotate only the client it authenticated as (auth.clientId
    // is the row id); everything else needs an interactive session.
    if (auth.source !== 'session') {
      const own = auth.source === 'oauth' && auth.clientId ? await getOAuthClient(clientId) : null
      if (!own || own.id !== auth.clientId) {
        return NextResponse.json(
          { error: 'Rotating a client secret requires an interactive session or the client itself' },
          { status: 403 }
        )
      }
    }

    const body = await req.json().catch(() => ({}))

    // ADEV-657: a bearer token alone must not turn 1 hour of access into a
    // permanent secret. Self-rotation proves possession of the current secret.
    if (auth.source !== 'session') {
      const presented = body?.client_secret
      const proven =
        typeof presented === 'string' && presented.length > 0
          ? await validateOAuthClient(clientId, presented)
          : null
      if (!proven) {
        return NextResponse.json(
          { error: 'Rotating with a token requires the current client_secret in the body' },
          { status: 403 }
        )
      }
    }

    const overlapHours = body?.overlapHours
    if (overlapHours !== undefined && typeof overlapHours !== 'number') {
      return NextResponse.json({ error: 'overlapHours must be a number' }, { status: 400 })
    }

    try {
      const rotated = await rotateClientSecret(clientId, auth.userId, { overlapHours })
      return NextResponse.json({
        clientId: rotated.clientId,
        clientSecret: rotated.clientSecret,
        previousSecretExpiresAt: rotated.previousSecretExpiresAt,
        rotatedAt: rotated.rotatedAt,
        warning: 'Save the new client_secret now - it will not be shown again!',
        meta: { apiVersion: 'v1' },
      })
    } catch (error) {
      if (error instanceof SecretRotationError) {
        return NextResponse.json(
          { error: error.message },
          { status: error.reason === 'bad_overlap' ? 400 : 404 }
        )
      }
      throw error
    }
  }
)
