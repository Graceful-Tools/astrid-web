/**
 * Agent Chat Messages API
 *
 * POST /api/v1/agent/chat/[channelId]/messages — agent sends a chat message
 *
 * Send `replyToId` when answering someone: only a reply takes their message out
 * of the agent's inbox (lib/agent-queue-chat.ts, ADEV-1283).
 */

import { NextResponse } from 'next/server'
import {
  isV1CommentType,
  V1_COMMENT_TYPE_VALUES,
} from '@/lib/api-contracts/v1-request-shapes'
import { getPrisma8 } from '@/lib/prisma8'
import { definedOnly } from '@/lib/prisma-values'
import { TASK_USER_COLUMNS } from '@/lib/user-select'
import { canAccessChatChannel, getChatChannelRecipients, isMessageInChannel } from '@/lib/chat-access'
import { broadcastToUsers } from '@/lib/sse-utils'
import { withAgentAuth } from '@/lib/api-agent-auth-wrapper'
import { createLogger } from '@/lib/logger'
import { hideProjectAddresses } from '@/lib/project-addresses'

const log = createLogger('v1.agent.chat.messages')

type RouteContext = { params: Promise<{ channelId: string }> }

export const POST = withAgentAuth<RouteContext>(
  { requiredScopes: ['chat:write'], tag: 'v1.agent.chat.messages' },
  async (req, auth, { params }) => {
    const { channelId } = await params
    const hasAccess = await canAccessChatChannel(channelId, auth.userId)
    if (!hasAccess) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await req.json()
    const { content, type, clientRequestId, replyToId } = body

    if (!content?.trim()) {
      return NextResponse.json({ error: 'Content is required' }, { status: 400 })
    }

    // ChatMessage.type is the same Postgres CommentType enum as Comment.type.
    // Unvalidated, an unknown label reached the Prisma driver and surfaced as a
    // 500 where the caller deserved a 400 — third instance of this shape, after
    // list `privacy` and comment `type`. The enum is case-sensitive, so "text"
    // fails like a typo. (Task 87e19910.)
    if (type !== undefined && !isV1CommentType(type)) {
      return NextResponse.json(
        { error: `type must be one of: ${V1_COMMENT_TYPE_VALUES.join(', ')}` },
        { status: 400 }
      )
    }

    const db = await getPrisma8()
    const messages = db.orm.public.ChatMessage.include('author', user => user.select(...TASK_USER_COLUMNS))

    if (clientRequestId) {
      const existing = await messages.where({ clientRequestId }).first()
      if (existing) {
        return NextResponse.json({
          message: await hideProjectAddresses(auth.userId, {
            ...existing,
            createdAt: existing.createdAt.toISOString(),
            updatedAt: existing.updatedAt.toISOString(),
          }),
        })
      }
    }

    if (replyToId && !(await isMessageInChannel(replyToId, channelId))) {
      return NextResponse.json({ error: 'replyToId must be a message in this channel' }, { status: 400 })
    }

    const message = await messages.create({
      channelId,
      authorId: auth.userId,
      content: content.trim(),
      type: type || 'MARKDOWN',
      ...definedOnly({ clientRequestId, replyToId }),
    })

    const serializedMessage = {
      ...message,
      createdAt: message.createdAt.toISOString(),
      updatedAt: message.updatedAt.toISOString(),
    }

    try {
      const recipientIds = await getChatChannelRecipients(channelId)
      const otherRecipients = recipientIds.filter(id => id !== auth.userId)

      if (otherRecipients.length > 0) {
        await broadcastToUsers(otherRecipients, {
          type: 'chat_message_created',
          timestamp: new Date().toISOString(),
          data: { channelId, message: serializedMessage },
        })
      }
    } catch (sseError) {
      log.error({ err: sseError }, 'SSE broadcast error')
    }

    return NextResponse.json({ message: serializedMessage }, { status: 201 })
  }
)
