/**
 * Acting on @mentions in a chat message.
 *
 * Legacy `POST /api/chat/channels/:id/messages` did this inline; v1 did not do
 * it at all, so a mention sent from iOS reached nobody. Task 26311472 — Jon:
 * "Check the IOS repo. If it is a bug. The fix if needed." It is a bug, and
 * checking `astrid-ios` is what established which parts of it are.
 *
 * THREE KINDS OF MENTION, and they are NOT equally safe to dispatch from v1:
 *
 *   human           → a bell row and its push.  Safe. iOS does nothing with
 *                     these; its only mention notification is driven by a
 *                     COMMENT sse event, not chat. Silently missing today.
 *
 *   external agent  → `chat_mention` SSE.       Safe. iOS parses only
 *                     `@[Astrid]`, so an @mention of any other agent is
 *                     handled by nobody on the v1 path.
 *
 *   Astrid          → server-side response.     NOT safe, and deliberately not
 *                     done here. See below.
 *
 * WHY ASTRID IS EXCLUDED. iOS runs Astrid ON DEVICE: ChatInputView calls
 * OnDeviceAstrid.respondIfNeeded(), which fires on `@[Astrid]` or any message
 * in a personal channel, and POSTs the reply to
 * /api/v1/chat/channels/:id/agent-response. If the server ALSO dispatched
 * Astrid, an iOS user would get two answers to one message. The server cannot
 * tell from the request whether the client is about to answer locally, so
 * adding it here would be trading silence for duplication.
 *
 * A client that will not answer locally says so by calling
 * /api/v1/chat/channels/:id/astrid-response (lib/astrid-handoff.ts). iOS and Mac
 * do when the device cannot; web always does (ADEV-1283).
 */

import { getPrisma8 } from '@/lib/prisma8'
import { broadcastToUsers } from '@/lib/sse-utils'
import { PushNotificationService } from '@/lib/push-notification-service'
import { createLogger } from '@/lib/logger'
import { ASTRID_EMAIL } from '@/lib/astrid-agent'
import { mentionedUserIds } from '@/lib/chat-mentions'
import { canAccessChatChannels } from '@/lib/chat-access'
import { actorNameOn } from '@/lib/notification-actor'
import { persistNotifications } from '@/lib/notification-store'
import { chatPlace } from '@/services/notification-inbox.service'

const log = createLogger('chat.mention-dispatch')

export interface MentionDispatchArgs {
  content: string | null | undefined
  channelId: string
  messageId: string
  sender: { id: string; name?: string | null; email?: string | null; isAIAgent?: boolean | null }
  /** Agents the sender's own computer answers as (ADEV-1284); they are not told as well. */
  handledAgentIds?: readonly string[]
}

export interface MentionDispatchResult {
  /** True when at least one AI agent was @mentioned — legacy uses this to decide auto-response. */
  agentMentioned: boolean
}

export async function dispatchChatMentions(
  args: MentionDispatchArgs
): Promise<MentionDispatchResult> {
  const { content, channelId, messageId, sender } = args
  const senderId = sender.id
  const senderName = sender.name || 'Someone'
  let agentMentioned = false

  // Mentioning yourself notifies nobody. Deduped as well, so `@[X] @[X]`
  // sends one push rather than two.
  const mentionedIds = mentionedUserIds(content).filter(id => id !== senderId)

  if (mentionedIds.length === 0) return { agentMentioned }

  const db = await getPrisma8()
  const users = await db.orm.public.User
    .where(user => user.id.in(mentionedIds))
    .select('id', 'isAIAgent', 'email')
    .all()

  const channel = await db.orm.public.ChatChannel
    .where({ id: channelId })
    .select('listId', 'name')
    .include('list', list => list.select('name'))
    .first()

  for (const user of users) {
    if (user.isAIAgent) {
      agentMentioned = true

      // Astrid is handled by the caller (legacy) or by the client (iOS) — see
      // the header. Only EXTERNAL agents are dispatched here.
      if (user.email === ASTRID_EMAIL) continue
      if (args.handledAgentIds?.includes(user.id)) continue

      await broadcastToUsers([user.id], {
        type: 'chat_mention',
        timestamp: new Date().toISOString(),
        data: {
          channelId,
          listId: channel?.listId || null,
          messageId,
          content,
          authorId: senderId,
          authorName: senderName,
          mentionedAgentId: user.id,
        },
      })
    }
  }

  const people = users.filter(user => !user.isAIAgent).map(user => user.id)
  if (people.length > 0) {
    // A failure here must not fail the message that is already saved.
    await notifyPeople({ ...args, people, channel, senderName }).catch(err =>
      log.error({ err }, 'Failed to notify people mentioned in chat'))
  }
  return { agentMentioned }
}

/**
 * The bell row, then its push in the same words (ADEV-1701): a push that is missed is still in the
 * bell. Only for somebody who can open the chat: the ids come from the message's own text, and both
 * quote it.
 */
async function notifyPeople(args: MentionDispatchArgs & {
  people: string[]
  channel: { listId: string | null; name: string | null; list: { name: string } | null } | null
  senderName: string
}): Promise<void> {
  const { people, channel, channelId, messageId, sender, senderName } = args
  const allowed = await canAccessChatChannels(people.map(userId => ({ channelId, userId })))
  const told = people.filter((_, i) => allowed[i])
  if (told.length === 0) return

  await persistNotifications({
    targets: told.map(userId => ({ userId, kind: 'mentioned' as const })),
    context: { chatMessageId: messageId, actorId: sender.id },
  })
  const listId = channel?.listId ?? null
  const push = {
    channelId,
    messageId,
    listId,
    place: chatPlace(channel),
    senderName: (await actorNameOn(sender, listId ? [listId] : [])) ?? senderName,
    content: args.content || '',
  }
  const pushService = new PushNotificationService()
  const sent = await Promise.allSettled(told.map(async userId => pushService.sendChatMentionNotification(userId, push)))
  for (const result of sent) {
    if (result.status === 'rejected') log.error({ err: result.reason }, 'Push notification error')
  }
}
