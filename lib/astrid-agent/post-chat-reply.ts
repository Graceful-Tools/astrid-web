/** Post a chat message as Astrid and broadcast it to everyone else in the channel. */

import { getPrisma8 } from '@/lib/prisma8'
import { isUniqueConstraintError } from '@/lib/prisma-errors'
import { TASK_USER_COLUMNS } from '@/lib/prisma8-shapes'
import { definedOnly } from '@/lib/prisma-values'
import { broadcastToUsers } from '@/lib/sse-utils'
import { createLogger } from '@/lib/logger'

const log = createLogger('astrid-agent.post-chat-reply')

/**
 * `clientRequestId` is the reply's idempotency key: the unique index refuses a
 * racing second post, which means the message is already answered.
 */
export async function postChatReply(args: {
  channelId: string
  authorId: string
  content: string
  clientRequestId?: string
}): Promise<void> {
  const { channelId, authorId, content, clientRequestId } = args
  const db = await getPrisma8()

  let message
  try {
    message = await db.orm.public.ChatMessage
      .include('author', user => user.select(...TASK_USER_COLUMNS))
      .create({ channelId, authorId, content, type: 'MARKDOWN', ...definedOnly({ clientRequestId }) })
  } catch (err) {
    if (isUniqueConstraintError(err)) {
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
