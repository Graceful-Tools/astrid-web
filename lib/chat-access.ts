/**
 * Chat channel access control utilities
 */

import type { Prisma } from '@prisma/client'
import { parseVirtualChatKey } from '@/lib/chat-channel-eligibility'
import { prisma } from '@/lib/prisma'
import { LIST_PEOPLE_SELECT, listPeopleIds } from '@/lib/list-people'
import { TASK_ACCESS_PROJECT } from '@/services/task-access'
import { hasExplicitListRole } from "@/lib/list-permissions"
import { getUserInstallationIds } from '@/lib/public-list-org-access'
import { canSeePublicList } from '@/lib/public-list-org-scope'

const CHANNEL_ACCESS_INCLUDE = {
  list: {
    include: {
      listMembers: true,
      project: TASK_ACCESS_PROJECT,
    },
  },
} as const

/**
 * The access rule, for a channel already in hand.
 * - Real list channels: user must be on the list, by a seat or through its project
 * - Virtual channels: user must own the virtual key
 *
 * `installationIds` is asked only for a public list, the one case that needs it.
 */
async function channelAllows(
  channel: Prisma.ChatChannelGetPayload<{ include: typeof CHANNEL_ACCESS_INCLUDE }> | null | undefined,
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
  const channel = await prisma.chatChannel.findUnique({
    where: { id: channelId },
    include: CHANNEL_ACCESS_INCLUDE,
  })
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
  const channels = await prisma.chatChannel.findMany({
    where: { id: { in: [...new Set(asked.map(({ channelId }) => channelId))] } },
    include: CHANNEL_ACCESS_INCLUDE,
  })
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
  const message = await prisma.chatMessage.findUnique({ where: { id: messageId }, select: { channelId: true } })
  return message?.channelId === channelId
}

/**
 * Get user IDs who should receive broadcasts for a channel
 */
export async function getChatChannelRecipients(channelId: string): Promise<string[]> {
  const channel = await prisma.chatChannel.findUnique({
    where: { id: channelId },
    include: {
      list: { select: LIST_PEOPLE_SELECT },
    },
  })

  if (!channel) return []

  // Virtual channel: just the owner
  if (channel.virtualKey) {
    const parsed = parseVirtualChatKey(channel.virtualKey)
    return parsed ? [parsed.userId] : []
  }

  return channel.list ? listPeopleIds(channel.list) : []
}
