/**
 * POST /api/v1/chat/service — the approved service that answers Messages for this
 * deployment asks what is waiting (ADEV-1377, lib/messages-service.ts).
 *
 * It learns that a message waits and where, not who wrote it or what it says: those
 * come with the claim. 404 on a deployment with no such service.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { pendingForService } from '@/lib/chat-computer'
import { authorizeMessagesService, isDenial } from '@/lib/messages-service'
import { runtimeBindingDenialResponse } from '@/lib/runtime-binding/denial-response'

export const POST = withAuth(
  { scopes: ['messages:answer'], tag: 'v1.chat.service' },
  async (_req, auth) => {
    const service = await authorizeMessagesService(auth)
    if (!service) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (isDenial(service)) return runtimeBindingDenialResponse(service)
    return NextResponse.json({
      ...(await pendingForService()),
      meta: { apiVersion: 'v1' as const, authSource: auth.source },
    })
  }
)
