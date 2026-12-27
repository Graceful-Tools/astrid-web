/**
 * When a chat message is Astrid's to answer (ADEV-1290).
 *
 * The server never starts Astrid from a posted message: it cannot tell whether
 * the client is about to answer on device (lib/chat-mention-dispatch.ts). So
 * the client decides, and asks. These are the rules docs/ARCHITECTURE.md lists
 * under "Agent Response Rules":
 *
 *   - Astrid is @mentioned: she answers, in any conversation.
 *   - Another agent is @mentioned: the message is that agent's, not hers.
 *   - Neither: she answers only where nobody else is reading, in My Tasks or in
 *     a list that is the person's alone.
 */

import { AGENT_MAILBOXES, agentEmail, isBrandAgentEmail } from '@/lib/brand/agent-emails'
import { getListMemberIds, isListOwner } from '@/lib/list-member-utils'
import type { TaskList, User } from '@/types/task'

/** The user ids in a message's `@[Display Name](user-id)` mentions, each once. */
export function mentionedUserIds(content: string | null | undefined): string[] {
  return [...new Set(Array.from((content ?? '').matchAll(/@\[[^\]]+\]\(([^)]+)\)/g), match => match[1]))]
}

export interface ChatPlace {
  /** The list this conversation belongs to; null for My Tasks and the other virtual lists. */
  listId: string | null | undefined
  lists: TaskList[]
  /** Everyone the composer can mention here, Astrid included. */
  members: User[]
}

function isPersonalChat({ listId, lists }: ChatPlace, userId: string): boolean {
  if (!listId) return true
  // A list that is not loaded may be shared, so it does not count as personal.
  const list = lists.find(l => l.id === listId)
  if (!list || list.privacy === 'PUBLIC') return false
  return isListOwner(list, userId) && getListMemberIds(list).every(id => id === userId)
}

export function shouldAskAstridToReply(content: string, userId: string, place: ChatPlace): boolean {
  if (!content.trim()) return false

  const ids = mentionedUserIds(content)
  const mentioned = place.members.filter(member => ids.includes(member.id))
  if (mentioned.some(member => member.email === agentEmail(AGENT_MAILBOXES.astrid))) return true
  if (mentioned.some(member => member.isAIAgent || isBrandAgentEmail(member.email))) return false

  return isPersonalChat(place, userId)
}
