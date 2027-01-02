/**
 * Chat channel access control utilities
 */

import type { CollectionRowOf } from '@prisma/orm-postgres/orm-client'
import { parseVirtualChatKey } from '@/lib/chat-channel-eligibility'
import { getPrisma8, type Prisma8Client } from '@/lib/prisma8'
import { listForAccess, listPeople } from '@/lib/prisma8-shapes'
import { listPeopleIds } from '@/lib/list-people'
import { hasExplicitListRole } from "@/lib/list-permissions"
import { getUserInstallationIds } from '@/lib/public-list-org-access'
import { canSeePublicList } from '@/lib/public-list-org-scope'

const channelForAccess = (db: Prisma8Client) => db.orm.public.ChatChannel.include('list', listForAccess(db.orm.public))
type ChannelForAccess = CollectionRowOf<ReturnType<typeof channelForAccess>>

/**
 * The access rule, for a channel already in hand.
 * - Real list channels: user must be on the list, by a seat or through its project
 * - Virtual channels: user must own the virtual key
 *
 * `installationIds` is asked only for a public list, the one case that needs it.
 */
async function channelAllows(
  channel: ChannelForAccess | null | undefined,
  userId: string,
  installationIds: () => Promise<number[]>,
): Promise<boolean> {
  if (!channel) return false

  // Virtual channel: only the user whose ID is in the virtualKey
  if (channel.virtualKey) {
    const parsed = parseVirtualChatKey(channel.virtualKey)
    return parsed?.userId === userId
  }

  // Real list channel: check list membership
  if (channel.list) {
    // Owner/admin/member via the canonical lookup (task e2803305).
    if (hasExplicitListRole({ id: userId }, channel.list as never)) return true
    // Public collaborative lists allow access
    // ...inside the list's organization when it has one (ADEV-1256).
    if (
      channel.list.privacy === 'PUBLIC' &&
      channel.list.publicListType === 'collaborative' &&
      canSeePublicList(channel.list, await installationIds())
    ) {
      return true
    }
    return false
  }

  return false
}

/** Check if a user can access a chat channel. */
export async function canAccessChatChannel(
  channelId: string,
  userId: string
): Promise<boolean> {
  const channel = await channelForAccess(await getPrisma8()).where({ id: channelId }).first()
  return channelAllows(channel, userId, () => getUserInstallationIds(userId))
}

/**
 * The same check for many channels in one query, for polled paths (ADEV-1697).
 * Answers in the order asked.
 */
export async function canAccessChatChannels(
  asked: ReadonlyArray<{ channelId: string; userId: string }>,
): Promise<boolean[]> {
  if (asked.length === 0) return []
  const channelIds = [...new Set(asked.map(({ channelId }) => channelId))]
  const channels = await channelForAccess(await getPrisma8()).where(channel => channel.id.in(channelIds)).all()
  const byId = new Map(channels.map(channel => [channel.id, channel]))

  const installations = new Map<string, Promise<number[]>>()
  const installationIds = (userId: string) => {
    const ids = installations.get(userId) ?? getUserInstallationIds(userId)
    installations.set(userId, ids)
    return ids
  }
  return Promise.all(
    asked.map(({ channelId, userId }) => channelAllows(byId.get(channelId), userId, () => installationIds(userId))),
  )
}

/** Is this a message in this channel? A reply may not point anywhere else. */
export async function isMessageInChannel(messageId: unknown, channelId: string): Promise<boolean> {
  if (typeof messageId !== 'string') return false
  const db = await getPrisma8()
  const message = await db.orm.public.ChatMessage.where({ id: messageId }).select('channelId').first()
  return message?.channelId === channelId
}

/**
 * Get user IDs who should receive broadcasts for a channel
 */
export async function getChatChannelRecipients(channelId: string): Promise<string[]> {
  const db = await getPrisma8()
  const channel = await db.orm.public.ChatChannel
    .where({ id: channelId })
    .include('list', listPeople(db.orm.public))
    .first()

  if (!channel) return []

  // Virtual channel: just the owner
  if (channel.virtualKey) {
    const parsed = parseVirtualChatKey(channel.virtualKey)
    return parsed ? [parsed.userId] : []
  }

  return channel.list ? listPeopleIds(channel.list) : []
}
