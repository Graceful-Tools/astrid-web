/** Post a chat message as Astrid and broadcast it to everyone else in the channel. */

import { prisma } from '@/lib/prisma'
import { definedOnly } from '@/lib/prisma-values'
import { broadcastToUsers } from '@/lib/sse-utils'
import { createLogger } from '@/lib/logger'

const log = createLogger('astrid-agent.post-chat-reply')

/**
 * `clientRequestId` is the reply's idempotency key: the unique index turns a
 * racing second post into P2002, which means the message is already answered.
 */
export async function postChatReply(args: {
  channelId: string
  authorId: string
  content: string
  clientRequestId?: string
}): Promise<void> {
  const { channelId, authorId, content, clientRequestId } = args

  let message
  try {
    message = await prisma.chatMessage.create({
      data: { channelId, authorId, content, type: 'MARKDOWN', ...definedOnly({ clientRequestId }) },
      include: {
        author: { select: { id: true, name: true, email: true, image: true, isAIAgent: true, aiAgentType: true } },
      },
    })
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') {
      log.info({ channelId, clientRequestId }, 'Reply already posted for this message')
      return
    }
    throw err
  }

  // The reply is saved. A failed broadcast only delays it to the next load.
  try {
    const { getChatChannelRecipients } = await import('@/lib/chat-access')
    const recipients = (await getChatChannelRecipients(channelId)).filter((id) => id !== authorId)
    if (recipients.length === 0) return
    await broadcastToUsers(recipients, {
      type: 'chat_message_created',
      timestamp: new Date().toISOString(),
      data: {
        channelId,
        message: { ...message, createdAt: message.createdAt.toISOString(), updatedAt: message.updatedAt.toISOString() },
      },
    })
  } catch (err) {
    log.error({ err, channelId }, 'Could not broadcast reply')
  }
}
