/**
 * Chat channel access control utilities
 */

import { parseVirtualChatKey } from '@/lib/chat-channel-eligibility'
import { prisma } from '@/lib/prisma'
import { hasExplicitListRole } from "@/lib/list-permissions"
import { getUserInstallationIds } from '@/lib/public-list-org-access'
import { canSeePublicList } from '@/lib/public-list-org-scope'

/**
 * Check if a user can access a chat channel.
 * - Real list channels: user must be list owner or member
 * - Virtual channels: user must own the virtual key
 */
export async function canAccessChatChannel(
  channelId: string,
  userId: string
): Promise<boolean> {
  const channel = await prisma.chatChannel.findUnique({
    where: { id: channelId },
    include: {
      list: {
        include: {
          listMembers: true,
          project: { select: { githubInstallationId: true } },
        },
      },
    },
  })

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
      canSeePublicList(channel.list, await getUserInstallationIds(userId))
    ) {
      return true
    }
    return false
  }

  return false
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
      list: {
        include: {
          listMembers: true,
        },
      },
    },
  })

  if (!channel) return []

  // Virtual channel: just the owner
  if (channel.virtualKey) {
    const parsed = parseVirtualChatKey(channel.virtualKey)
    return parsed ? [parsed.userId] : []
  }

  // Real list channel: all list members + owner
  if (channel.list) {
    const userIds = new Set<string>()
    userIds.add(channel.list.ownerId)
    channel.list.listMembers?.forEach(m => userIds.add(m.userId))
    return Array.from(userIds)
  }

  return []
}
