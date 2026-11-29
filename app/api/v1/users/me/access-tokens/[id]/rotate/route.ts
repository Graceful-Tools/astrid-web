/**
 * POST /api/v1/users/me/access-tokens/:id/rotate — replace an access token's
 * secret (AWTD-1567).
 *
 * The new token keeps the old one's permissions, explicit scopes (or none),
 * agent binding, description and lifetime; the old one is revoked in the same
 * transaction. The plaintext is returned once, here. An optional body
 * `{ overlapHours }` keeps the old token working that long instead (ADEV-439).
 *
 * Session-only, like minting and revoking: a token that could rotate itself
 * would let a leaked credential lock its owner out and keep the access.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { rotateAccessToken } from '@/lib/connections/rotate-access-token'
import type { V1AccessTokenRotateResponse } from '@/lib/api-contracts/v1-ios-shapes'

type RouteContext = { params: Promise<{ id: string }> }

export const POST = withAuth<RouteContext>(
  { scopes: ['user:write'], tag: 'v1.users.me.access-tokens.rotate', capability: 'integrationMcp' },
  async (req, auth, { params }) => {
    if (auth.source !== 'session') {
      return NextResponse.json(
        { error: 'Rotating an access token requires an interactive session' },
        { status: 403 }
      )
    }

    const { id } = await params
    const reqBody = await req.json().catch(() => ({}))
    const overlapHours = reqBody?.overlapHours
    if (overlapHours !== undefined && typeof overlapHours !== 'number') {
      return NextResponse.json({ error: 'overlapHours must be a number' }, { status: 400 })
    }

    const rotated = await rotateAccessToken(auth.userId, id, { overlapHours })
    if (!rotated.ok) {
      return NextResponse.json({ error: rotated.error }, { status: rotated.status })
    }

    const body: V1AccessTokenRotateResponse = {
      success: true,
      id: rotated.id,
      replacedId: rotated.replacedId,
      replacedExpiresAt: rotated.replacedExpiresAt?.toISOString() ?? null,
      token: rotated.token,
      permissions: rotated.permissions,
      scopes: rotated.scopes,
      expiresAt: rotated.expiresAt?.toISOString() ?? null,
      description: rotated.description,
      createdAt: rotated.createdAt.toISOString(),
      meta: { apiVersion: 'v1', authSource: auth.source },
    }
    return NextResponse.json(body)
  }
)
