/**
 * POST /api/v1/chat/service/requests/:messageId — the approved service claims, renews,
 * releases or answers one waiting message (ADEV-1377, lib/chat-computer.ts).
 *
 * Body: { action: 'claim' | 'heartbeat' | 'release' | 'reply', workerId, claimToken?, content? }
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { performRequestAction } from '@/lib/chat-computer-actions'
import { parseComputerRequestBody } from '@/lib/chat-computer-request'
import { authorizeMessagesService, isDenial, MessagesServiceDeniedError } from '@/lib/messages-service'
import { runtimeBindingDenialResponse } from '@/lib/runtime-binding/denial-response'

type RouteContext = { params: Promise<{ messageId: string }> }

export const POST = withAuth<RouteContext>(
  { scopes: ['messages:answer'], tag: 'v1.chat.service.requests' },
  async (req, auth, { params }) => {
    const service = await authorizeMessagesService(auth)
    if (!service) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (isDenial(service)) return runtimeBindingDenialResponse(service)

    const { messageId } = await params
    const parsed = parseComputerRequestBody(await req.json().catch(() => null), 'workerId')
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

    try {
      const { status, body } = await performRequestAction({ service }, messageId, parsed.value)
      return NextResponse.json(
        'error' in body ? body : { ...body, meta: { apiVersion: 'v1' as const, authSource: auth.source } },
        // The claim carries a token.
        { status, headers: { 'Cache-Control': 'no-store' } }
      )
    } catch (err) {
      // Suspended between the check above and the change.
      if (err instanceof MessagesServiceDeniedError) return runtimeBindingDenialResponse(err.denial)
      throw err
    }
  }
)
