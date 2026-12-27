/**
 * "I run it" for Messages (ADEV-1284): the sender's own computer answers.
 *
 *   record     when a message is posted, one row keyed on it. The row waits as
 *              long as the computer is off.
 *   check in   the computer says it is on and reads what is pending.
 *   claim      one conditional UPDATE, so of two computers exactly one wins. It
 *              holds a lease, renewed by heartbeat; a crashed computer's lease
 *              runs out and the message can be claimed again.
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
import { AGENT_MAILBOXES, agentEmail } from '@/lib/brand/agent-emails'
import { canAccessChatChannel, getChatChannelRecipients } from '@/lib/chat-access'
import { mentionedUserIds } from '@/lib/chat-mention-dispatch'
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
/** How long a claim lasts without a heartbeat. */
export const CLAIM_LEASE_MS = 3 * 60_000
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

  return {
    enabled: true,
    checkInSeconds: CHECK_IN_SECONDS,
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
  const request = await prisma.chatComputerRequest.findUnique({ where: { messageId } })
  if (!request || request.userId !== userId) return null
  return (await canAccessChatChannel(request.channelId, userId)) ? request : null
}

export async function claimRequest(
  action: ComputerAction,
): Promise<{ ok: true; claimToken: string; leaseExpiresAt: string } | Refusal> {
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
  return { ok: true, claimToken, leaseExpiresAt: leaseExpiresAt.toISOString() }
}

export async function renewClaim(
  action: ComputerAction & { claimToken: string },
): Promise<{ ok: true; leaseExpiresAt: string } | Refusal> {
  if (!(await ownRequest(action))) return NOT_FOUND
  const leaseExpiresAt = new Date(Date.now() + CLAIM_LEASE_MS)
  const { count } = await prisma.chatComputerRequest.updateMany({
    where: { messageId: action.messageId, userId: action.userId, claimToken: action.claimToken, answeredAt: null },
    data: { leaseExpiresAt },
  })
  if (count === 0) return LOST
  await markSeen(action.userId, action.computerId)
  return { ok: true, leaseExpiresAt: leaseExpiresAt.toISOString() }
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
  await announce(userId, request.channelId, messageId, 'answered')
  return { ok: true, duplicate: false, message }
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
