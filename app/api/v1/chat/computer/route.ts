/**
 * Messages answered by the caller's own computer (ADEV-1284, lib/chat-computer.ts).
 *
 * GET  /api/v1/chat/computer?channelId= — what the apps draw: the caller's open
 *      messages with their state, when their computer was last seen, and the agent
 *      it answers with.
 * POST /api/v1/chat/computer { computerId, name?, harness? } — the computer checks
 *      in and reads the messages waiting for it.
 */

import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/api-auth-wrapper'
import { checkIn, getComputerStatus } from '@/lib/chat-computer'
import { parseComputerId, parseHarness } from '@/lib/chat-computer-request'

export const GET = withAuth(
  { scopes: ['chat:read'], tag: 'v1.chat.computer' },
  async (req, auth) => {
    const channelId = new URL(req.url).searchParams.get('channelId')
    return NextResponse.json({
      ...(await getComputerStatus(auth.userId, channelId)),
      meta: { apiVersion: 'v1' as const, authSource: auth.source },
    })
  }
)

export const POST = withAuth(
  { scopes: ['chat:read', 'chat:write'], tag: 'v1.chat.computer' },
  async (req, auth) => {
    const body = await req.json().catch(() => null)
    const computerId = parseComputerId(body?.computerId)
    if (!computerId) {
      return NextResponse.json({ error: 'computerId is required (up to 128 characters)' }, { status: 400 })
    }
    const name = typeof body.name === 'string' ? body.name.trim().slice(0, 100) || undefined : undefined
    return NextResponse.json({
      ...(await checkIn({ userId: auth.userId, computerId, name, harness: parseHarness(body.harness) })),
      meta: { apiVersion: 'v1' as const, authSource: auth.source },
    })
  }
)
