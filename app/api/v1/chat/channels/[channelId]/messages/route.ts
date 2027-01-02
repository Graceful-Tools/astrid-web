/**
 * Chat Messages API v1
 *
 * GET  /api/v1/chat/channels/:channelId/messages — paginated messages
 * POST /api/v1/chat/channels/:channelId/messages — send a message
 */

import { NextResponse } from 'next/server'
import {
  isV1CommentType,
  V1_COMMENT_TYPE_VALUES,
} from '@/lib/api-contracts/v1-request-shapes'
import { dispatchChatMentions } from '@/lib/chat-mention-dispatch'
import { recordForOwnComputer } from '@/lib/chat-computer'
import { resolveAgentAuthor } from '@/lib/ai-agent-author'
import { getDeprecationWarning } from '@/lib/api-auth-middleware'
import { prisma } from '@/lib/prisma'
import { definedOnly } from '@/lib/prisma-values'
import { canAccessChatChannel, getChatChannelRecipients, isMessageInChannel } from '@/lib/chat-access'
import { broadcastToUsers } from '@/lib/sse-utils'
import { withAuth } from '@/lib/api-auth-wrapper'
import { createLogger } from '@/lib/logger'
import { hideProjectAddresses } from '@/lib/project-addresses'

import {
  fetchChatMessagePage,
  MESSAGE_AUTHOR_SELECT,
  SECURE_FILE_SELECT,
} from '@/lib/chat-message-page'

const log = createLogger('v1.chat.channels.messages')



type RouteContext = { params: Promise<{ channelId: string }> }

/**
 * GET /api/v1/chat/channels/:channelId/messages
 * Get paginated messages for a chat channel
 *
 * Query params:
 *   before?: string (ISO date cursor for pagination)
 *   limit?: number (default 50, max 100)
 */
export const GET = withAuth<RouteContext>(
  { scopes: ['chat:read'], tag: 'v1.chat.channels.messages' },
  async (req, auth, { params }) => {
    const { channelId } = await params
    const hasAccess = await canAccessChatChannel(channelId, auth.userId)
    if (!hasAccess) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const url = new URL(req.url)
    const page = await fetchChatMessagePage({
      channelId,
      before: url.searchParams.get('before'),
      limit: url.searchParams.get('limit'),
    })

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        ...(await hideProjectAddresses(auth.userId, page, { channelId })),
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)

/**
 * POST /api/v1/chat/channels/:channelId/messages
 * Send a message to a chat channel
 *
 * Body:
 * {
 *   content: string (required unless fileId provided)
 *   type?: 'TEXT' | 'MARKDOWN' | 'ATTACHMENT'
 *   fileId?: string (SecureFile ID to attach)
 *   replyToId?: string (the message this answers; for an agent, what takes it out of its inbox)
 *   clientRequestId?: string (for idempotency)
 *   aiAgentId?: string (sign the message as this AI agent, not the token owner)
 * }
 */
export const POST = withAuth<RouteContext>(
  { scopes: ['chat:write'], tag: 'v1.chat.channels.messages' },
  async (req, auth, { params }) => {
    const { channelId } = await params
    const hasAccess = await canAccessChatChannel(channelId, auth.userId)
    if (!hasAccess) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await req.json()
    const { content, type, fileId, replyToId, clientRequestId, aiAgentId } = body

    if (!content?.trim() && !fileId) {
      return NextResponse.json({ error: 'Content or file attachment is required' }, { status: 400 })
    }

    // ChatMessage.type is the same Postgres CommentType enum as Comment.type.
    // Unvalidated, an unknown label reached the driver and surfaced as a 500
    // where the caller deserved a 400 — the fourth and last route with this
    // shape, after list `privacy`, comment `type`, and the other two chat
    // routes. This one is the path iOS posts to, so it is the one that
    // mattered most and the one that landed last: the guard and this file
    // were on different branches until they merged. (Task 87e19910.)
    if (type !== undefined && !isV1CommentType(type)) {
      return NextResponse.json(
        { error: `type must be one of: ${V1_COMMENT_TYPE_VALUES.join(', ')}` },
        { status: 400 }
      )
    }

    if (clientRequestId) {
      const existing = await prisma.chatMessage.findUnique({
        where: { clientRequestId },
        include: {
          author: { select: MESSAGE_AUTHOR_SELECT },
          secureFiles: { select: SECURE_FILE_SELECT },
        },
      })
      if (existing) {
        log.info({ messageId: existing.id }, 'Idempotency hit (clientRequestId): returning existing chat message')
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

    // Sign agent-written messages with the agent, not the OAuth client's owner.
    // Same rule as task comments (AWTD-878), shared so the two cannot drift:
    // without it the scheduled /fixall run summary arrives in list chat under
    // the account holder's name and face.
    const author = await resolveAgentAuthor(auth, aiAgentId)
    if (!author.ok) {
      return NextResponse.json({ error: author.error }, { status: 400 })
    }
    if (author.authorId !== auth.userId) {
      log.info({ agentEmail: author.agentEmail }, 'Posting chat message as AI agent')
    }

    let message = await prisma.chatMessage.create({
      data: {
        channelId,
        authorId: author.authorId,
        content: content?.trim() || '',
        type: type || 'TEXT',
        ...definedOnly({ replyToId, clientRequestId }),
      },
      include: {
        author: { select: MESSAGE_AUTHOR_SELECT },
        secureFiles: { select: SECURE_FILE_SELECT },
      },
    })

    if (fileId) {
      try {
        await prisma.secureFile.update({
          where: {
            id: fileId,
            uploadedBy: auth.userId,
          },
          data: {
            chatMessageId: message.id,
          },
        })

        const updatedMessage = await prisma.chatMessage.findUnique({
          where: { id: message.id },
          include: {
            author: { select: MESSAGE_AUTHOR_SELECT },
            secureFiles: { select: SECURE_FILE_SELECT },
          },
        })

        if (updatedMessage) {
          message = updatedMessage
        }
      } catch (error) {
        log.error({ err: error, fileId }, 'Failed to associate file with chat message')
      }
    }

    const serializedMessage = {
      ...message,
      createdAt: message.createdAt.toISOString(),
      updatedAt: message.updatedAt.toISOString(),
    }

    try {
      const recipientIds = await getChatChannelRecipients(channelId)
      // Exclude the AUTHOR, not the token owner. When an agent signs the
      // message those differ, and filtering on auth.userId would drop the one
      // person who needs it — the list owner whose client minted the token —
      // so an agent's message would not appear until the next fetch.
      const otherRecipients = recipientIds.filter(id => id !== author.authorId)

      if (otherRecipients.length > 0) {
        await broadcastToUsers(otherRecipients, {
          type: 'chat_message_created',
          timestamp: new Date().toISOString(),
          data: { channelId, message: serializedMessage },
        })
      }
    } catch (sseError) {
      log.error({ err: sseError }, 'Failed to broadcast chat_message_created')
    }

    // @mentions. v1 dispatched none of these, so a mention sent from iOS
    // reached nobody — no push for a mentioned person, no chat_mention for an
    // external agent. Astrid is excluded on purpose; iOS answers her on
    // device. Full reasoning in lib/chat-mention-dispatch.ts. (Task 26311472.)
    //
    // Failure here must not fail a message that is already saved and
    // broadcast, so it is caught rather than awaited into the response.
    //
    // Before that: a sender who chose "I run it" is answered by their own
    // computer (ADEV-1284), and the agent it answers as must not also hear
    // the mention.
    let handledAgentIds: string[] = []
    try {
      const own = await recordForOwnComputer({
        messageId: message.id,
        userId: auth.userId,
        sentInApp: auth.source === 'session',
      })
      if (own.chosen) handledAgentIds = own.handledAgentIds
    } catch (computerError) {
      log.error({ err: computerError }, "Failed to record a message for the sender's computer")
    }
    try {
      await dispatchChatMentions({
        content,
        channelId,
        messageId: message.id,
        sender: message.author ?? { id: author.authorId },
        handledAgentIds,
      })
    } catch (mentionError) {
      log.error({ err: mentionError }, 'Failed to dispatch chat mentions')
    }

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        message: await hideProjectAddresses(auth.userId, serializedMessage),
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { status: 201, headers }
    )
  }
)
