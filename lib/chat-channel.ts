import { getPrisma8 } from '@/lib/prisma8'

/** What a channel belongs to: a list, or one person's virtual list (My Tasks). */
type ChatChannelKey = { listId: string } | { virtualKey: string }

/**
 * The channel for a key, made on first use. Access is the caller's job.
 *
 * `onConflict: 'skip'` is ON CONFLICT DO NOTHING: of two tabs opening the same new channel
 * at once, the loser reads the winner's row instead of failing (ADEV-1343).
 */
export async function getOrCreateChatChannel(key: ChatChannelKey, name: string) {
  const db = await getPrisma8()
  const channel = db.orm.public.ChatChannel.where(key)
  const existing = await channel.first()
  if (existing) return existing
  await db.orm.public.ChatChannel.createAndCount([{ ...key, name }], { onConflict: 'skip' })
  const created = await channel.first()
  if (!created) throw new Error('The chat channel was deleted as it was made')
  return created
}
