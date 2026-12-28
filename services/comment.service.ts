/**
 * The comment CREATE verb, in one place (epic 9dedd8aa).
 *
 * Five surfaces created comments and no two of them did the same work. The
 * columns that mattered were not style — they were guarantees that were simply
 * false depending on which door you came in through:
 *
 *   legacy app/api/tasks/[id]/comments        idempotency ✅  side effects ✅
 *   v1     app/api/v1/tasks/[id]/comments     idempotency ✅  side effects ✅
 *   MCP    mcp/handlers/comments.ts (stdio)   idempotency ❌  side effects ✅
 *   agent  app/api/v1/agent/tasks/[id]/...    idempotency ❌  side effects ❌
 *   MCP    operations/comment-operations.ts   idempotency ❌  side effects ❌
 *
 * `dispatchPostCommentSideEffects` is what sends an @-mention push, triggers
 * the mentioned AI agent, detects a workflow command (approve / ship-it /
 * changes) and invalidates stats. A surface that skipped it accepted the
 * comment, stored it, broadcast it — and then did none of the things a comment
 * is FOR. That hurt most on the MCP surface, because that is the door agents
 * come through: posting "ship it" or "@someone please look" through MCP was
 * inert. Task 390bccc3 fixed exactly this bug for the stdio MCP server, and
 * could not fix the HTTP one it did not know about. One implementation is how
 * that stops happening.
 *
 * Routes keep shaping their own RESPONSE — the wire formats genuinely differ
 * (v1 returns the Prisma row, the agent surface returns an `AgentComment`, MCP
 * returns an iOS-compatible shape) — but they no longer decide what creating a
 * comment means.
 */
import type { CommentType, Prisma } from '@prisma/client'
import { prisma } from '@/lib/prisma'
import { hasCapability } from '@/lib/brand/capabilities'
import { nameCommentAgents } from '@/lib/custom-agents/agent-names'
import { createLogger } from '@/lib/logger'
import { broadcastToUsers } from '@/lib/sse-utils'
import { applyCommentActorRule, commentAudience } from '@/lib/comment-permissions'
import { stopWorkingOnComment } from '@/lib/agent-comment-working'
import { getListMemberIds } from '@/lib/list-member-utils'
import { createCommentIdempotently, associateFileWithComment } from '@/lib/comments/create-comment'
import { dispatchPostCommentSideEffects } from '@/lib/comments/post-comment-side-effects'
import { agentEmail, isOpenClawAgentEmail } from '@/lib/brand/agent-emails'

const log = createLogger('services.comment')

/**
 * The canonical shape a created comment is read back in.
 *
 * A superset of what the surfaces each used to ask for, so no caller loses a
 * field. MCP still remaps `secureFiles` to its iOS-compatible names on the way
 * out — that is a response concern, not a creation concern.
 */
export const COMMENT_INCLUDE = {
  author: { select: { id: true, name: true, email: true, image: true, isAIAgent: true } },
  secureFiles: {
    select: { id: true, originalName: true, mimeType: true, fileSize: true, createdAt: true },
  },
} as const

/**
 * What the service needs to know about the task being commented on.
 *
 * Callers fetch and access-check the task themselves — the access rules
 * genuinely differ per surface (an agent may only comment on tasks assigned to
 * it; the collaborative-public rule applies only to the human surfaces) — and
 * then normalise it to this.
 */
export interface CommentTaskContext {
  id: string
  title: string
  creatorId: string | null
  assigneeId: string | null
  /**
   * Only the CREATE path reads this (agent wake-up). Update and delete need
   * the audience and nothing else, so their callers may omit it.
   */
  assignee?: {
    id?: string
    email: string | null
    name?: string | null
    isAIAgent: boolean
    aiAgentType?: string | null
  } | null
  lists: Array<{
    id: string
    name?: string | null
    ownerId?: string | null
    listMembers?: Array<{ userId: string }> | null
    githubRepositoryId?: string | null
    aiAgentConfiguredBy?: string | null
  }>
}

export interface CreateCommentArgs {
  task: CommentTaskContext
  /** The comment's AUTHOR — an agent id when an agent is speaking, never the credential owner. */
  authorId: string
  content: string
  type?: string
  parentCommentId?: string | null
  /** Offline retry safety. Absent on surfaces that do not send one. */
  clientRequestId?: unknown
  /** Client-provided ordering for offline-first submission. */
  createdAt?: Date
  /** Attachment to link, plus the user whose permission governs the link. */
  file?: { id: string; linkerUserId: string }
  /**
   * Extra ids that must receive the event beyond list members, creator and
   * assignee. The MCP surface resolves members through its own query.
   */
  additionalAudience?: string[]
  /**
   * Override the read-back shape. Defaults to COMMENT_INCLUDE; the legacy route
   * passes its own because its response embeds `replies`.
   */
  include?: Prisma.CommentInclude
}

export type CreateCommentOutcome<TComment = CreatedComment> =
  | { kind: 'created'; comment: TComment }
  | { kind: 'existing'; comment: TComment }
  | { kind: 'invalid'; error: string }
  | { kind: 'conflict'; error: string }

export type CreatedComment = Prisma.CommentGetPayload<{ include: typeof COMMENT_INCLUDE }>

/**
 * The fields the fan-out and side effects actually read.
 *
 * Callers may pass their own `include` — the legacy route embeds `replies` in
 * its response and cannot lose that shape — so the service is generic over the
 * row it reads back and only requires the columns it genuinely uses.
 */
export interface CommentForFanOut {
  id: string
  content: string
  authorId: string | null
  createdAt: Date
  type?: unknown
  parentCommentId?: string | null
  secureFiles?: unknown
  author?: { id: string; name: string | null; email: string | null; isAIAgent?: boolean } | null
  /** A GitHub comment's author with no Astrid identity (AWTD-1283). */
  remoteAuthorLogin?: string | null
}

/**
 * Create a comment and fire everything creating a comment implies.
 *
 * Returns `existing` when a `clientRequestId` replays, so callers can answer
 * 200 rather than minting a duplicate. Side effects run only for a genuinely
 * new comment — a replayed create must not send the push twice.
 */
export async function createCommentWithSideEffects<TComment = CreatedComment>(
  args: CreateCommentArgs,
): Promise<CreateCommentOutcome<TComment>> {
  const { task, authorId } = args
  const listIds = task.lists.map(list => list.id)
  const include =(args.include ?? COMMENT_INCLUDE) as typeof COMMENT_INCLUDE

  const creation = await createCommentIdempotently({
    taskId: task.id,
    authorId,
    clientRequestId: args.clientRequestId,
    data: {
      content: args.content,
      type: (args.type as CommentType) || 'TEXT',
      parentCommentId: args.parentCommentId || null,
      ...(args.createdAt && !isNaN(args.createdAt.getTime()) && { createdAt: args.createdAt }),
    },
    include,
  })

  if (creation.kind === 'invalid' || creation.kind === 'conflict') return creation
  if (creation.kind === 'existing') {
    log.info({ commentId: creation.comment.id }, 'Idempotency hit: returning existing comment')
    const [existing] = await nameCommentAgents([creation.comment], listIds)
    return { kind: 'existing', comment: existing } as CreateCommentOutcome<TComment>
  }

  let comment = creation.comment

  if (args.file) {
    comment = (await linkFile(comment, args.file, include)) ?? comment
  }
  // Its author as the people on these lists know them, in the event and the answer alike (ADEV-1414).
  comment = (await nameCommentAgents([comment], listIds))[0]

  // Each of these is best-effort and independently guarded: a comment that is
  // already stored must not fail its request because a downstream fan-out did.
  await linkReportedGoals(task.id, comment.content, authorId)
  broadcastCommentCreated(comment, task, authorId, args.additionalAudience)
  pingOpenClawAssignee(comment, task, authorId)
  await runSideEffects(comment, task, authorId)
  await pushToGitHub(comment.id, task.id)

  return { kind: 'created', comment } as CreateCommentOutcome<TComment>
}

/** A `GOAL: g1` line in a work report links the task to that goal (ADEV-271). Best-effort like the rest. */
async function linkReportedGoals(taskId: string, content: string, authorId: string): Promise<void> {
  if (!content.includes('GOAL:')) return
  try {
    const { linkGoalsFromReport } = await import('@/services/goal-link.service')
    await linkGoalsFromReport(taskId, content, authorId)
  } catch (err) {
    log.error({ err, taskId }, 'Failed to link the goals a report names')
  }
}

/**
 * A comment on a GitHub-backed issue or PR goes to GitHub too (AWTD-1116 P5c)
 * — queued, so a GitHub hiccup retries instead of failing the comment.
 * Free on a deployment without GitHub Projects: no import, no query.
 */
async function pushToGitHub(commentId: string, taskId: string): Promise<void> {
  if (!hasCapability('githubProjects')) return
  try {
    const { enqueueCommentPush } = await import('@/services/github-sync-jobs.service')
    await enqueueCommentPush(commentId, taskId)
  } catch (err) {
    log.error({ err, commentId }, 'Failed to queue the comment for GitHub')
  }
}

async function linkFile(
  comment: CreatedComment,
  file: { id: string; linkerUserId: string },
  include: typeof COMMENT_INCLUDE,
): Promise<CreatedComment | null> {
  try {
    return await associateFileWithComment({
      fileId: file.id,
      commentId: comment.id,
      include,
      canLink: async candidate => {
        if (candidate.uploadedBy === file.linkerUserId) return true
        if (candidate.chatMessage?.channelId) {
          const { canAccessChatChannel } = await import('@/lib/chat-access')
          return canAccessChatChannel(candidate.chatMessage.channelId, file.linkerUserId)
        }
        return false
      },
    })
  } catch (err) {
    log.error({ err }, 'Failed to associate file with comment')
    return null
  }
}

/**
 * Who hears about a new comment.
 *
 * The author STAYS in: their phone, Mac and other tabs are separate SSE
 * connections under one user id, and they are the whole reason this event
 * exists. Receivers dedupe on comment id. Only an AI-agent author is dropped,
 * to stop an agent answering its own comment. (Task cb1581e0 —
 * `applyCommentActorRule` in lib/comment-permissions.ts.)
 *
 * Exported for a comment that arrives from GitHub (AWTD-1283): it is stored
 * without the create verb's side effects, the push back to GitHub above all,
 * but clients must still hear of it.
 */
export function broadcastCommentCreated(
  comment: CommentForFanOut,
  task: CommentTaskContext,
  authorId: string,
  additionalAudience?: string[],
): void {
  try {
    const userIds = new Set<string>(additionalAudience ?? [])

    for (const list of task.lists) {
      for (const id of getListMemberIds(list as never)) userIds.add(id)
    }
    if (task.assigneeId) userIds.add(task.assigneeId)
    if (task.creatorId) userIds.add(task.creatorId)

    applyCommentActorRule(userIds, {
      id: authorId,
      isAIAgent: Boolean(comment.author?.isAIAgent),
    })

    if (userIds.size === 0) return

    const authorName =
      comment.author?.name ||
      comment.author?.email ||
      (comment.remoteAuthorLogin ? `@${comment.remoteAuthorLogin}` : null) ||
      'Someone'

    broadcastToUsers(Array.from(userIds), {
      type: 'comment_created',
      timestamp: new Date().toISOString(),
      data: {
        taskId: task.id,
        // The payload is the UNION of what the surfaces each used to send, so
        // unifying creation did not quietly drop a field some client reads.
        taskTitle: task.title,
        commentId: comment.id,
        commentContent: comment.content.substring(0, 100),
        commenterName: authorName,
        userId: authorId,
        listNames: task.lists.map(l => l.name).filter(Boolean),
        comment: {
          id: comment.id,
          content: comment.content,
          authorName,
          authorId: comment.authorId,
          isAgent: Boolean(comment.author?.isAIAgent),
          createdAt: new Date(comment.createdAt).toISOString(),
          type: comment.type,
          author: comment.author,
          // Only on a GitHub board, so hosted Astrid's payload is unchanged.
          ...(comment.remoteAuthorLogin && { remoteAuthorLogin: comment.remoteAuthorLogin }),
          parentCommentId: comment.parentCommentId ?? null,
          secureFiles: comment.secureFiles ?? [],
        },
      },
    })
  } catch (err) {
    log.error({ err }, 'Failed to broadcast comment_created')
  }
}

/**
 * Direct ping to an OpenClaw assignee so the agent picks the work up without
 * subscribing to the broader comment_created channel.
 */
function pingOpenClawAssignee(
  comment: CommentForFanOut,
  task: CommentTaskContext,
  authorId: string,
): void {
  try {
    const email = task.assignee?.email
    if (!task.assigneeId || !email) return
    if (!isOpenClawAgentEmail(email) && email !== agentEmail('openclaw')) return
    if (authorId === task.assigneeId) return

    broadcastToUsers([task.assigneeId], {
      type: 'agent_task_comment',
      timestamp: new Date().toISOString(),
      data: {
        taskId: task.id,
        taskTitle: task.title,
        comment: {
          id: comment.id,
          content: comment.content,
          authorName: comment.author?.name || comment.author?.email || null,
          authorId: comment.authorId,
          isAgent: false,
          createdAt: new Date(comment.createdAt).toISOString(),
        },
      },
    })
    log.info({ agentEmail: email }, 'Sent agent_task_comment to OpenClaw agent')
  } catch (err) {
    log.error({ err }, 'Failed to broadcast agent_task_comment')
  }
}

/**
 * @-mention push and agent triggering, workflow command detection, AI assignee
 * wake-up, stats invalidation. The two surfaces that skipped this are the whole
 * reason this service exists.
 */
async function runSideEffects(
  comment: CommentForFanOut,
  task: CommentTaskContext,
  authorId: string,
): Promise<void> {
  try {
    // Always look the commenter up by authorId rather than reusing
    // `comment.author`. Callers choose their own include — the legacy route's
    // uses safeUserSelect — so the loaded author is not guaranteed to carry
    // `isAIAgent`, and getting that wrong makes an agent's comment look human
    // to the side effects. (Caught by the d9e4aae0 regression test.)
    const commenter = await prisma.user.findUnique({
      where: { id: authorId },
      select: { id: true, name: true, email: true, isAIAgent: true },
    })
    if (!commenter) return
    // The agent holding the task has answered (ADEV-1311). Never throws.
    if (commenter.isAIAgent && task.assigneeId === commenter.id) await stopWorkingOnComment(task.id, commenter.id)

    await dispatchPostCommentSideEffects({
      comment: { id: comment.id, content: comment.content },
      task: {
        id: task.id,
        title: task.title,
        creatorId: task.creatorId,
        assigneeId: task.assigneeId,
        assignee: task.assignee
          ? {
              id: task.assignee.id,
              email: task.assignee.email,
              name: task.assignee.name,
              isAIAgent: task.assignee.isAIAgent,
              aiAgentType: task.assignee.aiAgentType ?? null,
            }
          : null,
        lists: task.lists.map(l => ({
          id: l.id,
          githubRepositoryId: l.githubRepositoryId ?? null,
          aiAgentConfiguredBy: l.aiAgentConfiguredBy ?? null,
        })),
      },
      commenter: {
        id: commenter.id,
        name: commenter.name,
        email: commenter.email,
        isAIAgent: Boolean(commenter.isAIAgent),
      },
    })
  } catch (err) {
    log.error({ err }, 'post-comment side effects failed')
  }
}

/**
 * The comment UPDATE verb.
 *
 * Two surfaces implemented this identically-but-separately. Nothing was broken
 * here; it was one edit away from being broken, which is the same problem a
 * little earlier. Permission stays with the caller — the surfaces return
 * different error envelopes — but what an edit MEANS is here.
 *
 * The editor STAYS in the audience, unlike delete: components/task-detail.tsx
 * renders the new text from this event, and the editor's other devices need it
 * as much as anyone's. (Task 130508e3.)
 */
export async function updateCommentWithSideEffects<TComment = CreatedComment>(args: {
  commentId: string
  content: string
  task: CommentTaskContext
  editor: { id: string; name?: string | null; email?: string | null }
  include?: Prisma.CommentInclude
}): Promise<TComment> {
  const include = (args.include ?? COMMENT_INCLUDE) as typeof COMMENT_INCLUDE

  const updated = await prisma.comment.update({
    where: { id: args.commentId },
    data: { content: args.content, updatedAt: new Date() },
    include,
  })
  const [comment] = await nameCommentAgents([updated], args.task.lists.map(list => list.id))

  broadcastCommentUpdated(comment, args.task, args.editor)

  return comment as TComment
}

function broadcastCommentUpdated(
  comment: CommentForFanOut & { updatedAt?: Date },
  task: CommentTaskContext,
  editor: { id: string; name?: string | null; email?: string | null },
): void {
  try {
    const userIds = commentAudience(task)
    if (userIds.size === 0) return

    broadcastToUsers(Array.from(userIds), {
      type: 'comment_updated',
      timestamp: new Date().toISOString(),
      data: {
        taskId: task.id,
        taskTitle: task.title,
        commentId: comment.id,
        commentContent: comment.content.substring(0, 100),
        editorName: editor.name || editor.email || 'Someone',
        userId: editor.id,
        listNames: task.lists.map(l => l.name).filter(Boolean),
        comment: {
          id: comment.id,
          content: comment.content,
          type: comment.type,
          author: comment.author,
          createdAt: comment.createdAt,
          updatedAt: comment.updatedAt,
          parentCommentId: comment.parentCommentId ?? null,
        },
      },
    })
  } catch (err) {
    log.error({ err }, 'Failed to broadcast comment_updated')
  }
}

/**
 * The comment DELETE verb.
 *
 * Three surfaces implemented this and they disagreed twice. v1 dropped an
 * AI-agent deleter from the audience while legacy and MCP passed no actor at
 * all, so an agent deleting through those doors received its own event — the
 * exact echo `applyCommentActorRule` was extracted to prevent (task cb1581e0).
 * And v1 omitted `taskTitle` and `deletedByName`, so what a client could render
 * depended on which door the deleter used. Both are settled here.
 *
 * Unlike update, the actor rule DOES apply: removal is idempotent by id, so a
 * human's other devices still want the event, but an agent must not react to
 * its own deletion.
 */
export async function deleteCommentWithSideEffects(args: {
  commentId: string
  task: CommentTaskContext
  actor: { id: string; name?: string | null; email?: string | null; isAIAgent?: boolean | null }
}): Promise<void> {
  await prisma.comment.delete({ where: { id: args.commentId } })

  try {
    const userIds = commentAudience(args.task, {
      id: args.actor.id,
      isAIAgent: args.actor.isAIAgent,
    })
    if (userIds.size === 0) return

    broadcastToUsers(Array.from(userIds), {
      type: 'comment_deleted',
      timestamp: new Date().toISOString(),
      data: {
        taskId: args.task.id,
        taskTitle: args.task.title,
        commentId: args.commentId,
        deletedByName: args.actor.name || args.actor.email || 'Someone',
        userId: args.actor.id,
        listNames: args.task.lists.map(l => l.name).filter(Boolean),
      },
    })
  } catch (err) {
    log.error({ err }, 'Failed to broadcast comment_deleted')
  }
}
