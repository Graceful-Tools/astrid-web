/**
 * POST /api/v1/chat/computer/requests/:messageId — the caller's computer claims,
 * renews, releases or answers one of their messages (ADEV-1284, lib/chat-computer.ts).
 *
 * Body: { action: 'claim' | 'heartbeat' | 'release' | 'reply', computerId, claimToken?, content? }
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { claimRequest, releaseClaim, renewClaim, replyToRequest } from '@/lib/chat-computer'
import { parseComputerRequestBody, type ComputerRequestBody } from '@/lib/chat-computer-request'

type RouteContext = { params: Promise<{ messageId: string }> }

function perform(body: ComputerRequestBody, userId: string, messageId: string) {
  const who = { userId, messageId, computerId: body.computerId }
  switch (body.action) {
    case 'claim':
      return claimRequest(who)
    case 'heartbeat':
      return renewClaim({ ...who, claimToken: body.claimToken })
    case 'release':
      return releaseClaim({ ...who, claimToken: body.claimToken })
    case 'reply':
      return replyToRequest({ ...who, claimToken: body.claimToken, content: body.content })
  }
}

export const POST = withAuth<RouteContext>(
  { scopes: ['chat:write'], tag: 'v1.chat.computer.requests' },
  async (req, auth, { params }) => {
    const { messageId } = await params
    const parsed = parseComputerRequestBody(await req.json().catch(() => null))
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    const result = await perform(parsed.value, auth.userId, messageId)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    const { ok: _ok, ...answer } = result
    const created = 'duplicate' in answer && !answer.duplicate
    return NextResponse.json(
      { ...answer, meta: { apiVersion: 'v1' as const, authSource: auth.source } },
      { status: created ? 201 : 200 }
    )
  }
)
