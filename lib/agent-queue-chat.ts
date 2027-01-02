/**
 * The chat half of the agent queue's inbox, and the comment excerpt it shares with the task half.
 * Split out of lib/agent-queue.ts, which is on the oversized-files ratchet.
 */

import { getPrisma8 } from '@/lib/prisma8'
import type { AgentAttentionMessage } from '@/lib/agent-queue'
import { AGENT_MAILBOXES } from '@/lib/brand/agent-emails'
import { OWN_COMPUTER_MAILBOXES } from '@/lib/chat-computer-request'
import { messagesServiceBindingId } from '@/lib/messages-service-setting'

/** How much unanswered conversation one poll reports (see lib/agent-queue.ts). */
export const ATTENTION_LIMIT = 100

/**
 * From here on a message is answered by a REPLY to it (`replyToId`), not by
 * whatever the agent posts next (ADEV-1283). Older messages keep the old rule:
 * nothing linked replies then, so the new one would bring back all of history.
 */
export const REPLY_RULE_SINCE = new Date('2026-12-27T00:00:00Z')

/**
 * Messages in the board's channel this agent has not answered: a person's, or
 * another agent's that @mentions it.
 *
 * An automatic post, such as a deploy report signed by the agent, answers
 * nobody. It used to move a "last spoke" watermark past every earlier message,
 * and those people never heard back (ADEV-1283).
 *
 * For messages before REPLY_RULE_SINCE the watermark still applies. It comes
 * from its own query rather than from the page: the agent's last message need
 * not be ON the page.
 */
export async function unansweredChatMessages({
  agentId,
  mailbox,
  listId,
  includeChat,
  skipped,
}: {
  agentId: string
  mailbox: string
  listId: string | null
  includeChat: boolean
  skipped: string[]
}): Promise<AgentAttentionMessage[]> {
  if (!includeChat) {
    // Named, not silent. A token without the scope must not be indistinguishable
    // from a channel with nothing in it.
    skipped.push(
      "list chat: this token does not carry chat:read, so the board's channel was not read",
    )
    return []
  }

  // The approved service alone answers as the assistant (ADEV-1377), recorded message or not.
  if (mailbox === AGENT_MAILBOXES.astrid && messagesServiceBindingId()) return []

  // No board named, no channel to read. Not a skip — there is nothing there to
  // have missed.
  if (!listId) return []

  const db = await getPrisma8()
  const channel = await db.orm.public.ChatChannel.where({ listId }).select('id').first()

  // A list whose chat nobody has opened has no channel row yet. Quiet, not broken.
  if (!channel) return []

  const lastOwn = await db.orm.public.ChatMessage
    .where({ channelId: channel.id, authorId: agentId })
    .orderBy(message => message.createdAt.desc())
    .select('createdAt')
    .first()

  const { or } = await import('@prisma/orm-postgres/orm-client')
  const messages = await db.orm.public.ChatMessage
    .where({ channelId: channel.id })
    .where(message => message.authorId.neq(agentId))
    .where(message => message.replies.none({ authorId: agentId }))
    // The sender's own computer answers these (ADEV-1285); a second answer from here would repeat it.
    // The approved service (ADEV-1377) answers for the assistant alone.
    .with(rows => mailbox === AGENT_MAILBOXES.astrid && rows.where(message => message.computerRequest.none()))
    .with(rows => mailbox !== AGENT_MAILBOXES.astrid && OWN_COMPUTER_MAILBOXES.includes(mailbox)
      && rows.where(message => message.computerRequest.none({ forService: false })))
    .where(message => or(message.author.some({ isAIAgent: false }), message.content.like(`%](${agentId})%`)))
    .with(rows => lastOwn !== null && rows.where(message => or(
      message.createdAt.gte(REPLY_RULE_SINCE),
      message.createdAt.gt(lastOwn.createdAt),
    )))
    .orderBy(message => message.createdAt.desc())
    .limit(ATTENTION_LIMIT)
    .select('id', 'content', 'createdAt', 'authorId')
    .include('author', user => user.select('name'))
    .all()

  // Oldest first: a conversation reads in the order it was said.
  return messages.reverse().map(message => ({
    id: message.id,
    channelId: channel.id,
    authorId: message.authorId,
    authorName: message.author?.name ?? null,
    content: message.content,
    createdAt: message.createdAt.toISOString(),
  }))
}

/** Enough of a comment to recognise it; the full text is one call away. */
export function excerpt(content: string): string {
  const flattened = content.replace(/\s+/g, ' ').trim()
  return flattened.length > 280 ? `${flattened.slice(0, 277)}...` : flattened
}
