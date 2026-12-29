/**
 * POST /api/v1/chat/computer/requests/:messageId — the caller's computer claims,
 * renews, releases or answers one of their messages (ADEV-1284, lib/chat-computer.ts).
 *
 * Body: { action: 'claim' | 'heartbeat' | 'release' | 'reply', computerId, claimToken?, content? }
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { performRequestAction } from '@/lib/chat-computer-actions'
import { parseComputerRequestBody } from '@/lib/chat-computer-request'

type RouteContext = { params: Promise<{ messageId: string }> }

export const POST = withAuth<RouteContext>(
  { scopes: ['chat:write'], tag: 'v1.chat.computer.requests' },
  async (req, auth, { params }) => {
    const { messageId } = await params
    const parsed = parseComputerRequestBody(await req.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const { status, body } = await performRequestAction({ userId: auth.userId }, messageId, parsed.value)
    return NextResponse.json(
      'error' in body ? body : { ...body, meta: { apiVersion: 'v1' as const, authSource: auth.source } },
      { status }
    )
  }
)
