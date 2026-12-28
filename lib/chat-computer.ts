/**
 * "I run it" for Messages (ADEV-1284): the sender's own computer answers.
 *
 *   record     when a message is posted, one row keyed on it. The row waits as
 *              long as the computer is off.
 *   check in   the computer says it is on and reads what is pending.
 *   claim      one conditional UPDATE, so of two computers exactly one wins. It
 *              holds a lease, renewed by heartbeat; a crashed computer's lease
 *              runs out and the message can be claimed again.
 *   release    the computer stopped without an answer; the message waits again.
 *   reply      conditional on the claim, and the chat message carries the
 *              reply key, so a retry returns the first answer.
 *
 * ONLY THE SENDER REACHES THEIR COMPUTER. The row's `userId` is the message's
 * author, its author's own choice is what records it, and every read and claim
 * is filtered on it. A message another member (or an agent, or a tool holding
 * the person's token) posts in the same list never makes a row.
 *
 * No Claude login or token passes through here.
 */

import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { ensureAstridAgent } from '@/lib/astrid-agent'
import { spokenAgentName, startTyping, stopTyping } from '@/lib/astrid-agent/typing-indicator'
import { AGENT_MAILBOXES, agentEmail } from '@/lib/brand/agent-emails'
import { canAccessChatChannel, getChatChannelRecipients } from '@/lib/chat-access'
import { mentionedUserIds } from '@/lib/chat-mentions'
import { MESSAGE_AUTHOR_SELECT, SECURE_FILE_SELECT } from '@/lib/chat-message-page'
import { replyRequestId } from '@/lib/chat-reply-key'
import { createLogger } from '@/lib/logger'
import { claimable, ownComputerAnswers } from '@/lib/messages-choice'
import { broadcastToUsers } from '@/lib/sse-utils'
import type { ChatComputerRequestState, ChatComputerStatus } from '@/types/chat'

const log = createLogger('chat.computer')

/** How often the computer is asked to check in, and how long its silence reads as off. */
export const CHECK_IN_SECONDS = 45
export const OFFLINE_AFTER_MS = 2 * 60_000
/** How often a working computer renews its claim, and how long the claim lasts without it. */
export const RENEW_SECONDS = 20
export const CLAIM_LEASE_MS = 60_000
const PENDING_LIMIT = 20

export function isComputerOnline(lastSeenAt: Date | null | undefined, now: Date): boolean {
  return !!lastSeenAt && now.getTime() - lastSeenAt.getTime() < OFFLINE_AFTER_MS
}

export function requestState(
  request: { leaseExpiresAt: Date | null },
  computerOnline: boolean,
  now: Date,
): ChatComputerRequestState {
  if (request.leaseExpiresAt && request.leaseExpiresAt > now) return 'working'
  return computerOnline ? 'waiting' : 'offline'
}

// ─── Recording ───────────────────────────────────────────────────

export type RecordResult =
  | { chosen: false }
  | { chosen: true; recorded: boolean; handledAgentIds: string[] }

/**
 * Record a posted message for its sender's computer. `chosen` says the sender
 * runs Messages themselves, so nothing else may answer as Astrid or Claude;
 * `recorded` says this message is one their computer will answer: anything in
 * a personal channel, or a mention of Astrid or Claude in a list.
 */
export async function recordForOwnComputer(args: {
  messageId: string
  userId: string
  /** False for a tool acting with the person's token: it may not start a run. */
  sentInApp: boolean
}): Promise<RecordResult> {
  const { messageId, userId, sentInApp } = args
  if (!(await ownComputerAnswers(userId))) return { chosen: false }

  const message = await prisma.chatMessage.findUnique({
    where: { id: messageId },
    select: { authorId: true, content: true, channelId: true, channel: { select: { virtualKey: true } } },
  })
  // Someone else's message, or an agent signing on the person's account: not them
  // asking. Their choice still stands, so no provider is called for them either.
  if (!message || message.authorId !== userId) return { chosen: true, recorded: false, handledAgentIds: [] }

  const mentioned = mentionedUserIds(message.content)
  const agents = await prisma.user.findMany({
    where: {
      OR: [
        { email: { in: [agentEmail(AGENT_MAILBOXES.astrid), agentEmail(AGENT_MAILBOXES.claude)] } },
        { id: { in: mentioned }, isAIAgent: true },
      ],
    },
    select: { id: true, email: true },
  })
  // Without her row a personal message would be dropped with nothing said.
  const astrid =
    agents.find(agent => agent.email === agentEmail(AGENT_MAILBOXES.astrid)) ?? (await ensureAstridAgent())
  const claude = agents.find(agent => agent.email === agentEmail(AGENT_MAILBOXES.claude))
  const handledAgentIds = [astrid?.id, claude?.id].filter((id): id is string => !!id)

  const mentionedOwn = mentioned.find(id => handledAgentIds.includes(id))
  // In a personal channel any message is for the assistant, unless it names a different agent.
  const namesAnotherAgent = agents.some(agent => mentioned.includes(agent.id) && !handledAgentIds.includes(agent.id))
  const agentId = mentionedOwn ?? (message.channel.virtualKey && !namesAnotherAgent ? astrid?.id : undefined)
  if (!agentId || !message.content.trim() || !sentInApp) {
    return { chosen: true, recorded: false, handledAgentIds }
  }

  const { count } = await prisma.chatComputerRequest.createMany({
    data: [{ messageId, channelId: message.channelId, userId, agentId }],
    skipDuplicates: true,
  })
  if (count > 0) await announce(userId, message.channelId, messageId, 'waiting')
  return { chosen: true, recorded: true, handledAgentIds }
}

// ─── What the apps draw ──────────────────────────────────────────

export async function getComputerStatus(userId: string, channelId: string | null): Promise<ChatComputerStatus> {
  if (!(await ownComputerAnswers(userId))) {
    return { enabled: false, computer: { online: false, lastSeenAt: null, name: null }, requests: [] }
  }
  const now = new Date()
  const [computer, requests] = await Promise.all([
    prisma.chatComputer.findFirst({ where: { userId }, orderBy: { lastSeenAt: 'desc' } }),
    prisma.chatComputerRequest.findMany({
      where: { userId, answeredAt: null, ...(channelId ? { channelId } : {}) },
      orderBy: { createdAt: 'asc' },
      take: 100,
      include: { agent: { select: { name: true } } },
    }),
  ])
  const online = isComputerOnline(computer?.lastSeenAt, now)
  return {
    enabled: true,
    computer: { online, lastSeenAt: computer?.lastSeenAt.toISOString() ?? null, name: computer?.name ?? null },
    requests: requests.map(request => ({
      messageId: request.messageId,
      channelId: request.channelId,
      state: requestState(request, online, now),
      agentName: spokenAgentName(request.agent.name),
      createdAt: request.createdAt.toISOString(),
    })),
  }
}

// ─── The computer's side ─────────────────────────────────────────

async function markSeen(userId: string, computerId: string, name?: string): Promise<void> {
  const lastSeenAt = new Date()
  await prisma.chatComputer.upsert({
    where: { userId_computerId: { userId, computerId } },
    create: { userId, computerId, name: name ?? null, lastSeenAt },
    update: { lastSeenAt, ...(name ? { name } : {}) },
  })
}

export interface PendingMessage {
  messageId: string
  channelId: string
  listId: string | null
  content: string
  createdAt: string
  agent: { id: string; name: string | null; email: string }
}

export async function checkIn(args: { userId: string; computerId: string; name?: string }): Promise<{
  enabled: boolean
  pending: PendingMessage[]
  checkInSeconds: number
  /** Whose messages these are, so the assistant there knows who it is answering (ADEV-1364). */
  person?: { name: string | null }
}> {
  const { userId, computerId, name } = args
  if (!(await ownComputerAnswers(userId))) return { enabled: false, pending: [], checkInSeconds: CHECK_IN_SECONDS }
  await markSeen(userId, computerId, name)

  const rows = await prisma.chatComputerRequest.findMany({
    where: { userId, answeredAt: null, ...claimable(new Date()) },
    orderBy: { createdAt: 'asc' },
    take: PENDING_LIMIT,
    select: {
      messageId: true,
      channelId: true,
      createdAt: true,
      message: { select: { content: true } },
      channel: { select: { listId: true } },
      agent: { select: { id: true, name: true, email: true } },
    },
  })

  // Access is asked again now: the person may have left the list since. Such a row
  // can never be answered, so it goes, or it would hold a place in this page for good.
  const readable = new Map<string, boolean>()
  for (const channelId of new Set(rows.map(row => row.channelId))) {
    readable.set(channelId, await canAccessChatChannel(channelId, userId))
  }
  const unreadable = [...readable].filter(([, allowed]) => !allowed).map(([channelId]) => channelId)
  if (unreadable.length > 0) {
    await prisma.chatComputerRequest.deleteMany({ where: { userId, answeredAt: null, channelId: { in: unreadable } } })
  }

  const person = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } })
  return {
    enabled: true,
    checkInSeconds: CHECK_IN_SECONDS,
    person: { name: person?.name ?? null },
    pending: rows
      .filter(row => readable.get(row.channelId))
      .map(row => ({
        messageId: row.messageId,
        channelId: row.channelId,
        listId: row.channel.listId,
        content: row.message.content,
        createdAt: row.createdAt.toISOString(),
        agent: row.agent,
      })),
  }
}

interface ComputerAction {
  userId: string
  computerId: string
  messageId: string
}

type Refusal = { ok: false; status: 404 | 409; error: string }
const NOT_FOUND: Refusal = { ok: false, status: 404, error: 'Message not found' }
const LOST: Refusal = { ok: false, status: 409, error: 'Another computer holds this message, or it is answered' }

/** The caller's own request, in a channel they can still open; null otherwise. */
async function ownRequest({ userId, messageId }: ComputerAction) {
  const request = await prisma.chatComputerRequest.findUnique({
    where: { messageId },
    include: { agent: { select: { name: true } } },
  })
  if (!request || request.userId !== userId) return null
  return (await canAccessChatChannel(request.channelId, userId)) ? request : null
}

export async function claimRequest(
  action: ComputerAction,
): Promise<{ ok: true; claimToken: string; leaseExpiresAt: string; renewSeconds: number } | Refusal> {
  const request = await ownRequest(action)
  // Switched back to "Astrid runs it": nothing new may start on the computer.
  if (!request || !(await ownComputerAnswers(action.userId))) return NOT_FOUND

  const now = new Date()
  const claimToken = randomUUID()
  const leaseExpiresAt = new Date(now.getTime() + CLAIM_LEASE_MS)
  const { count } = await prisma.chatComputerRequest.updateMany({
    where: { messageId: action.messageId, userId: action.userId, answeredAt: null, ...claimable(now) },
    data: { claimToken, computerId: action.computerId, leaseExpiresAt },
  })
  if (count === 0) return LOST

  await markSeen(action.userId, action.computerId)
  await announce(action.userId, request.channelId, action.messageId, 'working')
  await showTyping(request, true)
  return { ok: true, claimToken, leaseExpiresAt: leaseExpiresAt.toISOString(), renewSeconds: RENEW_SECONDS }
}

export async function renewClaim(
  action: ComputerAction & { claimToken: string },
): Promise<{ ok: true; leaseExpiresAt: string } | Refusal> {
  const request = await ownRequest(action)
  if (!request) return NOT_FOUND
  const leaseExpiresAt = new Date(Date.now() + CLAIM_LEASE_MS)
  const { count } = await prisma.chatComputerRequest.updateMany({
    where: { messageId: action.messageId, userId: action.userId, claimToken: action.claimToken, answeredAt: null },
    data: { leaseExpiresAt },
  })
  if (count === 0) return LOST
  await markSeen(action.userId, action.computerId)
  // Sent again on each renewal: apps hide the dots 45 seconds after the last start.
  await showTyping(request, true)
  return { ok: true, leaseExpiresAt: leaseExpiresAt.toISOString() }
}

/** The computer stopped without an answer (an error, or it is shutting down): the message waits again. */
export async function releaseClaim(action: ComputerAction & { claimToken: string }): Promise<{ ok: true } | Refusal> {
  const request = await ownRequest(action)
  if (!request) return NOT_FOUND
  const { count } = await prisma.chatComputerRequest.updateMany({
    where: { messageId: action.messageId, userId: action.userId, claimToken: action.claimToken, answeredAt: null },
    data: { claimToken: null, computerId: null, leaseExpiresAt: null },
  })
  if (count === 0) return LOST
  await showTyping(request, false)
  await announce(action.userId, request.channelId, action.messageId, 'waiting')
  return { ok: true }
}

/**
 * A tool holding the person's token changed a message: the words are no longer
 * the person's, so their computer must not act on them.
 */
export async function withdrawFromComputer(messageId: string): Promise<void> {
  await prisma.chatComputerRequest.deleteMany({ where: { messageId, answeredAt: null } })
}

const REPLY_INCLUDE = {
  author: { select: MESSAGE_AUTHOR_SELECT },
  secureFiles: { select: SECURE_FILE_SELECT },
} as const

type ReplyRow = Prisma.ChatMessageGetPayload<{ include: typeof REPLY_INCLUDE }>

const serialize = (message: ReplyRow) => ({
  ...message,
  createdAt: message.createdAt.toISOString(),
  updatedAt: message.updatedAt.toISOString(),
})

export async function replyToRequest(
  action: ComputerAction & { claimToken: string; content: string },
): Promise<{ ok: true; duplicate: boolean; message: ReturnType<typeof serialize> } | Refusal> {
  const request = await ownRequest(action)
  if (!request) return NOT_FOUND
  const { messageId, userId, claimToken } = action
  const clientRequestId = replyRequestId(messageId)

  let reply: ReplyRow | null
  try {
    reply = await prisma.$transaction(async tx => {
      const { count } = await tx.chatComputerRequest.updateMany({
        where: { messageId, userId, claimToken, answeredAt: null },
        data: { answeredAt: new Date(), leaseExpiresAt: null },
      })
      if (count === 0) return null
      return tx.chatMessage.create({
        data: {
          channelId: request.channelId,
          authorId: request.agentId,
          content: action.content.trim(),
          type: 'MARKDOWN',
          clientRequestId,
        },
        include: REPLY_INCLUDE,
      })
    })
  } catch (err) {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') throw err
    // Answered already by another path (the server, before the choice changed). Close the row.
    await prisma.chatComputerRequest.updateMany({
      where: { messageId, userId, answeredAt: null },
      data: { answeredAt: new Date(), leaseExpiresAt: null },
    })
    await showTyping(request, false)
    await announce(userId, request.channelId, messageId, 'answered')
    reply = null
  }

  if (!reply) {
    const first = await prisma.chatMessage.findUnique({ where: { clientRequestId }, include: REPLY_INCLUDE })
    if (!first || first.channelId !== request.channelId) return LOST
    return { ok: true, duplicate: true, message: serialize(first) }
  }

  const message = serialize(reply)
  try {
    await markSeen(userId, action.computerId)
    const recipients = (await getChatChannelRecipients(request.channelId)).filter(id => id !== request.agentId)
    if (recipients.length > 0) {
      await broadcastToUsers(recipients, {
        type: 'chat_message_created',
        timestamp: new Date().toISOString(),
        data: { channelId: request.channelId, message },
      })
    }
  } catch (err) {
    // The reply is saved; a failed broadcast must not make the computer send it again.
    log.error({ err, messageId }, "Could not broadcast a computer's reply")
  }
  await showTyping(request, false)
  await announce(userId, request.channelId, messageId, 'answered')
  return { ok: true, duplicate: false, message }
}

/**
 * The typing events every shipped app already draws, to everyone who will see the
 * answer, as when the server writes it. They say the agent is working, not where.
 */
async function showTyping(
  request: { channelId: string; agentId: string; agent: { name: string | null } },
  working: boolean,
): Promise<void> {
  try {
    const recipients = (await getChatChannelRecipients(request.channelId)).filter(id => id !== request.agentId)
    const scope = { scope: 'channel' as const, scopeId: request.channelId }
    if (working) {
      startTyping({ recipients, agentId: request.agentId, agentName: spokenAgentName(request.agent.name) ?? undefined, scope })
    } else {
      stopTyping({ recipients, agentId: request.agentId, scope })
    }
  } catch (err) {
    log.warn({ err, channelId: request.channelId }, 'Could not send a typing event')
  }
}

/** Tell the sender's own apps and computers. Nobody else learns a computer is involved. */
async function announce(
  userId: string,
  channelId: string,
  messageId: string,
  state: 'waiting' | 'working' | 'answered',
): Promise<void> {
  try {
    await broadcastToUsers([userId], {
      type: 'chat_computer_updated',
      timestamp: new Date().toISOString(),
      data: { channelId, messageId, state },
    })
  } catch (err) {
    log.warn({ err, messageId }, 'Could not announce a computer update')
  }
}
