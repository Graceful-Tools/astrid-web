/**
 * Individual Chat Message API v1
 *
 * GET    /api/v1/chat/messages/:id — get a single message
 * PUT    /api/v1/chat/messages/:id — update a message
 * DELETE /api/v1/chat/messages/:id — delete a message
 */

import { NextResponse } from 'next/server'
import { getDeprecationWarning } from '@/lib/api-auth-middleware'
import { getPrisma8 } from '@/lib/prisma8'
import { chatMessageFull, projectPeople } from '@/lib/prisma8-shapes'
import { canAccessChatChannel, getChatChannelRecipients } from '@/lib/chat-access'
import { withdrawFromComputer } from '@/lib/chat-computer'
import { broadcastToUsers } from '@/lib/sse-utils'
import { withAuth } from '@/lib/api-auth-wrapper'
import { createLogger } from '@/lib/logger'
import { hideProjectAddresses } from '@/lib/project-addresses'
import { canUserManageList } from "@/lib/list-permissions"

const log = createLogger('v1.chat.messages.id')

type RouteContext = { params: Promise<{ id: string }> }

/**
 * GET /api/v1/chat/messages/:id
 * Get a single chat message by ID
 */
export const GET = withAuth<RouteContext>(
  { scopes: ['chat:read'], tag: 'v1.chat.messages.id' },
  async (_req, auth, { params }) => {
    const { id } = await params

    const db = await getPrisma8()
    const message = await chatMessageFull(db.orm.public).where({ id }).first()

    if (!message) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 })
    }

    const hasAccess = await canAccessChatChannel(message.channelId, auth.userId)
    if (!hasAccess) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 })
    }

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        message: await hideProjectAddresses(auth.userId, {
          ...message,
          createdAt: message.createdAt.toISOString(),
          updatedAt: message.updatedAt.toISOString(),
        }),
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)

/**
 * PUT /api/v1/chat/messages/:id
 * Update a chat message (only the author can update)
 *
 * Body: { content: string }
 */
export const PUT = withAuth<RouteContext>(
  { scopes: ['chat:write'], tag: 'v1.chat.messages.id' },
  async (req, auth, { params }) => {
    const { id } = await params
    const body = await req.json()

    if (!body.content || typeof body.content !== 'string') {
      return NextResponse.json(
        { error: 'content is required and must be a string' },
        { status: 400 }
      )
    }

    const db = await getPrisma8()
    const existingMessage = await db.orm.public.ChatMessage.where({ id }).select('authorId', 'channelId').first()

    if (!existingMessage) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 })
    }

    const hasAccess = await canAccessChatChannel(existingMessage.channelId, auth.userId)
    if (!hasAccess) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 })
    }

    if (existingMessage.authorId !== auth.userId) {
      return NextResponse.json(
        { error: 'You can only edit your own messages' },
        { status: 403 }
      )
    }

    // Before the new words are saved, so a computer can never read them (ADEV-1284).
    if (auth.source !== 'session') await withdrawFromComputer(id)

    const message = await chatMessageFull(db.orm.public)
      .where({ id })
      .updateFirst({ content: body.content.trim(), updatedAt: new Date() })
    // Deleted since it was read above.
    if (!message) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 })
    }

    const serializedMessage = {
      ...message,
      createdAt: message.createdAt.toISOString(),
      updatedAt: message.updatedAt.toISOString(),
    }

    try {
      const recipientIds = await getChatChannelRecipients(existingMessage.channelId)
      const otherRecipients = recipientIds.filter(rid => rid !== auth.userId)

      if (otherRecipients.length > 0) {
        await broadcastToUsers(otherRecipients, {
          type: 'chat_message_updated',
          timestamp: new Date().toISOString(),
          data: {
            channelId: existingMessage.channelId,
            message: serializedMessage,
          },
        })
      }
    } catch (sseError) {
      log.error({ err: sseError }, 'Failed to broadcast chat_message_updated')
    }

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        message: serializedMessage,
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)

/**
 * DELETE /api/v1/chat/messages/:id
 * Delete a chat message (author or list owner/admin can delete)
 */
export const DELETE = withAuth<RouteContext>(
  { scopes: ['chat:write'], tag: 'v1.chat.messages.id' },
  async (_req, auth, { params }) => {
    const { id } = await params

    const db = await getPrisma8()
    const existingMessage = await db.orm.public.ChatMessage
      .where({ id })
      .select('authorId', 'channelId')
      .include('channel', channel => channel.include('list', list => list
        .include('listMembers', members => members.select('userId', 'role'))
        .include('project', projectPeople(db.orm.public))))
      .first()

    if (!existingMessage?.channel) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 })
    }

    const hasAccess = await canAccessChatChannel(existingMessage.channelId, auth.userId)
    if (!hasAccess) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 })
    }

    const isAuthor = existingMessage.authorId === auth.userId
    const isListOwnerOrAdmin = canUserManageList(
      { id: auth.userId },
      existingMessage.channel.list as never,
    )

    if (!isAuthor && !isListOwnerOrAdmin) {
      return NextResponse.json(
        { error: 'You can only delete your own messages or messages in lists you manage' },
        { status: 403 }
      )
    }

    const deleted = await db.orm.public.ChatMessage.where({ id }).select('id').deleteFirst()
    // Deleted since it was read above, and whoever did it told everyone.
    if (!deleted) {
      return NextResponse.json({ error: 'Message not found' }, { status: 404 })
    }

    try {
      const recipientIds = await getChatChannelRecipients(existingMessage.channelId)
      const otherRecipients = recipientIds.filter(rid => rid !== auth.userId)

      if (otherRecipients.length > 0) {
        await broadcastToUsers(otherRecipients, {
          type: 'chat_message_deleted',
          timestamp: new Date().toISOString(),
          data: {
            channelId: existingMessage.channelId,
            messageId: id,
          },
        })
      }
    } catch (sseError) {
      log.error({ err: sseError }, 'Failed to broadcast chat_message_deleted')
    }

    const headers: Record<string, string> = {}
    const deprecationWarning = getDeprecationWarning(auth)
    if (deprecationWarning) {
      headers['X-Deprecation-Warning'] = deprecationWarning
    }

    return NextResponse.json(
      {
        success: true,
        message: 'Message deleted successfully',
        meta: { apiVersion: 'v1', authSource: auth.source },
      },
      { headers }
    )
  }
)
