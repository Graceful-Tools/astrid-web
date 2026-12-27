/**
 * POST /api/v1/chat/computer/requests/:messageId — the caller's computer claims,
 * renews or answers one of their messages (ADEV-1284, lib/chat-computer.ts).
 *
 * Body: { action: 'claim' | 'heartbeat' | 'reply', computerId, claimToken?, content? }
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { claimRequest, renewClaim, replyToRequest } from '@/lib/chat-computer'
import { parseComputerRequestBody } from '@/lib/chat-computer-request'

type RouteContext = { params: Promise<{ messageId: string }> }

export const POST = withAuth<RouteContext>(
  { scopes: ['chat:write'], tag: 'v1.chat.computer.requests' },
  async (req, auth, { params }) => {
    const { messageId } = await params
    const parsed = parseComputerRequestBody(await req.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const who = { userId: auth.userId, messageId, computerId: parsed.value.computerId }
    const result =
      parsed.value.action === 'claim'
        ? await claimRequest(who)
        : parsed.value.action === 'heartbeat'
          ? await renewClaim({ ...who, claimToken: parsed.value.claimToken })
          : await replyToRequest({ ...who, claimToken: parsed.value.claimToken, content: parsed.value.content })

    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    const { ok: _ok, ...answer } = result
    const created = 'duplicate' in answer && !answer.duplicate
    return NextResponse.json(
      { ...answer, meta: { apiVersion: 'v1' as const, authSource: auth.source } },
      { status: created ? 201 : 200 }
    )
  }
)
