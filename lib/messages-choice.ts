/**
 * Who answers a person's Messages (ADEV-1284): "Astrid runs it" (`api`, the
 * default) or "I run it" (`polling`, lib/chat-computer.ts).
 *
 * Offered only behind the `messages_own_computer` flag, off until the computer
 * side has shipped (ADEV-1285): before that nothing would collect a message.
 */

import { prisma } from '@/lib/prisma'
import { getMessagesMode, setMessagesMode, type MessagesMode } from '@/lib/ai/agent-execution-mode'
import { isFeatureEnabled } from '@/lib/feature-flags'
import { messagesServiceBindingId } from '@/lib/messages-service-setting'

/** The person's choice, or null where it is not offered to them. Fails closed. */
export async function offeredMessagesMode(userId: string): Promise<MessagesMode | null> {
  // One approved service answers for everyone here, so there is nothing to choose (ADEV-1377).
  if (messagesServiceBindingId()) return null
  const offered = await isFeatureEnabled('messages_own_computer', userId).catch(() => false)
  return offered ? getMessagesMode(userId) : null
}

export async function ownComputerAnswers(userId: string): Promise<boolean> {
  return (await offeredMessagesMode(userId)) === 'polling'
}

/** Rows no computer holds: never claimed, or the claim ran out. */
export function claimable(now: Date) {
  return { OR: [{ leaseExpiresAt: null }, { leaseExpiresAt: { lte: now } }] }
}

/** Save the choice. False when it is not offered to this person. */
export async function chooseMessagesMode(userId: string, mode: MessagesMode): Promise<boolean> {
  if ((await offeredMessagesMode(userId)) === null) return false
  await setMessagesMode(userId, mode)
  if (mode === 'api') {
    // Nothing will collect these now. One a computer is already answering keeps its row.
    await prisma.chatComputerRequest.deleteMany({
      where: { userId, forService: false, answeredAt: null, ...claimable(new Date()) },
    })
  }
  return true
}
