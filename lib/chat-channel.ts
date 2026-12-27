import type { ChatChannel } from '@prisma/client'
import { prisma } from '@/lib/prisma'

/** What a channel belongs to: a list, or one person's virtual list (My Tasks). */
type ChatChannelKey = { listId: string } | { virtualKey: string }

/**
 * The channel for a key, made on first use. Access is the caller's job.
 *
 * Not `upsert`: Prisma runs this one as a read then an insert, so of two tabs opening
 * the same new channel at once, one got a unique-constraint error (ADEV-1343).
 * `skipDuplicates` is ON CONFLICT DO NOTHING, so the loser reads the winner's row.
 */
export async function getOrCreateChatChannel(key: ChatChannelKey, name: string): Promise<ChatChannel> {
  const existing = await prisma.chatChannel.findUnique({ where: key })
  if (existing) return existing
  await prisma.chatChannel.createMany({ data: [{ ...key, name }], skipDuplicates: true })
  return prisma.chatChannel.findUniqueOrThrow({ where: key })
}
