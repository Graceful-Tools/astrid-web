/**
 * Chat channel access control utilities
 */

import { parseVirtualChatKey } from '@/lib/chat-channel-eligibility'
import { prisma } from '@/lib/prisma'
import { LIST_PEOPLE_SELECT, listPeopleIds } from '@/lib/list-people'
import { TASK_ACCESS_PROJECT } from '@/services/task-access'
import { hasExplicitListRole } from "@/lib/list-permissions"
import { getUserInstallationIds } from '@/lib/public-list-org-access'
import { canSeePublicList } from '@/lib/public-list-org-scope'

/**
 * Check if a user can access a chat channel.
 * - Real list channels: user must be on the list, by a seat or through its project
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
          project: TASK_ACCESS_PROJECT,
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
