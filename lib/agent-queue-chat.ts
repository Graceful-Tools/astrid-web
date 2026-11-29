/**
 * The chat half of the agent queue's inbox, and the comment excerpt it shares with the task half.
 * Split out of lib/agent-queue.ts, which is on the oversized-files ratchet.
 */

import { prisma } from '@/lib/prisma'
import type { AgentAttentionMessage } from '@/lib/agent-queue'

/** How much unanswered conversation one poll reports (see lib/agent-queue.ts). */
export const ATTENTION_LIMIT = 100

/**
 * List-chat replies posted since the agent last spoke in the board's channel.
 *
 * The watermark comes from its own query rather than from the page: the agent's
 * last message need not be ON the page, and deducing it from what is there
 * would report a whole quiet channel as unanswered on every run.
 */
export async function unansweredChatMessages({
  agentId,
  listId,
  includeChat,
  skipped,
}: {
  agentId: string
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

  // No board named, no channel to read. Not a skip — there is nothing there to
  // have missed.
  if (!listId) return []

  const channel = await prisma.chatChannel.findUnique({
    where: { listId },
    select: { id: true },
  })

  // A list whose chat nobody has opened has no channel row yet. Quiet, not broken.
  if (!channel) return []

  const lastOwn = await prisma.chatMessage.findFirst({
    where: { channelId: channel.id, authorId: agentId },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  })

  const messages = await prisma.chatMessage.findMany({
    where: {
      channelId: channel.id,
      authorId: { not: agentId },
      ...(lastOwn ? { createdAt: { gt: lastOwn.createdAt } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: ATTENTION_LIMIT,
    select: {
      id: true,
      content: true,
      createdAt: true,
      authorId: true,
      author: { select: { id: true, name: true, isAIAgent: true } },
    },
  })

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
