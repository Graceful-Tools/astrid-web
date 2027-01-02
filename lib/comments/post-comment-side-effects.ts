/**
 * Shared post-comment side effects.
 *
 * Both the legacy `/api/tasks/[id]/comments` route and the versioned
 * `/api/v1/tasks/[id]/comments` route need to fire the same side effects after
 * a comment is created: push notifications, AI-agent triggering on @-mentions,
 * workflow command detection (approve/ship-it/changes), AI-agent workflow
 * resume, and stats invalidation. Keeping them in one place prevents the
 * surfaces from drifting (e.g. iOS comments not waking up the assigned agent
 * because v1 lacked the trigger logic).
 *
 * All side effects are best-effort: failures are logged and swallowed so they
 * never fail the request that already created the comment.
 */
import { prisma } from '@/lib/prisma'
import { invalidateUserStats } from '@/lib/user-stats'
import { getAgentService } from '@/lib/ai/agent-config'
import { isPollingOnlyAgent, resolveAgentRunOwnerId } from '@/lib/ai/agent-execution-mode'
import { createLogger } from '@/lib/logger'
import { actorNameOn } from '@/lib/notification-actor'
import { fanOutComment, type NotificationKind } from '@/lib/notifications'
import { persistNotifications } from '@/lib/notification-store'
import { isOptionOneReply } from '@/lib/merge-approval'
import { wantsPush } from '@/lib/notification-recipient'
import { boundDispatchHold } from '@/lib/runtime-binding/task-runtime'

const log = createLogger('comments.post-comment-side-effects')


interface CommenterInfo {
  id: string
  name: string | null | undefined
  email: string | null | undefined
  isAIAgent: boolean
}

interface TaskInfo {
  id: string
  identifier?: string | null
  title: string
  creatorId: string | null
  assigneeId: string | null
  assignee: {
    id?: string
    email: string | null
    name?: string | null
    isAIAgent: boolean
    aiAgentType?: string | null
  } | null
  lists: Array<{
    id: string
    githubRepositoryId?: string | null
    aiAgentConfiguredBy?: string | null
  }>
}

interface CommentInfo {
  id: string
  content: string
}

export interface PostCommentSideEffectsOptions {
  comment: CommentInfo
  task: TaskInfo
  commenter: CommenterInfo
}

const MENTION_REGEX = /@\[([^\]]+)\]\(([^)]+)\)/g
/** Marks automation output: it never wakes the assigned agent (below). */
export const SYSTEM_GENERATED_MARKER = '<!-- SYSTEM_GENERATED_COMMENT -->'

function extractMentionedUserIds(content: string): Set<string> {
  const ids = new Set<string>()
  let match: RegExpExecArray | null
  const regex = new RegExp(MENTION_REGEX.source, MENTION_REGEX.flags)
  while ((match = regex.exec(content)) !== null) {
    ids.add(match[2])
  }
  return ids
}

/**
 * Fire all post-comment side effects. Safe to await — never throws.
 */
export async function dispatchPostCommentSideEffects(
  opts: PostCommentSideEffectsOptions
): Promise<void> {
  const { comment, task, commenter } = opts
  const isSystemGenerated = comment.content.includes(SYSTEM_GENERATED_MARKER)

  await Promise.allSettled([
    invalidateStatsForOthersTask(task, commenter.id),
    notifyMentionsAndTriggerAgents(comment, task, commenter),
    detectWorkflowAction(comment, task.id, commenter),
    notifyAssigneeAgent(comment, task, commenter, isSystemGenerated),
    wakePollingAgent(comment, task, commenter),
    reopenMergeCard(comment, task, commenter),
  ])
}

/**
 * A "1 — Land it" from somebody who does not own the board approves nothing, but it makes the merge
 * card inert: post the card again (ADEV-1717). Imported lazily because it posts a comment itself.
 */
async function reopenMergeCard(
  comment: CommentInfo,
  task: TaskInfo,
  commenter: CommenterInfo
): Promise<void> {
  if (commenter.isAIAgent || !isOptionOneReply(comment.content)) return
  const { answerNonOwnerMergeTap } = await import('@/services/merge-card-tap.service')
  await answerNonOwnerMergeTap({ taskId: task.id, commentId: comment.id })
}

/**
 * Opt-in event-driven wake (AWTD-1556): a reply to a polling agent nudges the
 * board's worker instead of waiting for its next poll. Imported lazily because
 * lib/agent-wake reads this module's SYSTEM_GENERATED_MARKER. Never throws.
 */
async function wakePollingAgent(
  comment: CommentInfo,
  task: TaskInfo,
  commenter: CommenterInfo
): Promise<void> {
  if (process.env.ASTRID_AGENT_WAKE !== 'on') return
  const { wakeAgentsForComment } = await import('@/lib/agent-wake')
  await wakeAgentsForComment({ taskId: task.id, comment, commenter })
}

async function invalidateStatsForOthersTask(
  task: TaskInfo,
  commenterId: string
): Promise<void> {
  if (task.creatorId === commenterId || !task.creatorId) return
  try {
    await invalidateUserStats(commenterId)
  } catch (err) {
    log.error({ err: err }, '[comments] Failed to invalidate user stats:')
  }
}

async function notifyMentionsAndTriggerAgents(
  comment: CommentInfo,
  task: TaskInfo,
  commenter: CommenterInfo
): Promise<void> {
  const mentionedUserIds = extractMentionedUserIds(comment.content || '')

  const kindByUser = await persistInAppCommentNotifications(comment, task, commenter, mentionedUserIds)

  let pushService: import('@/lib/push-notification-service').PushNotificationService | null = null
  const commenterName = commenter.name || commenter.email || 'Someone'
  /** One person's push, saying what their row for this comment says (ADEV-1695). */
  const pushComment = async (userId: string, kind: NotificationKind) => {
    if (!pushService) {
      const { PushNotificationService } = await import('@/lib/push-notification-service')
      pushService = new PushNotificationService()
    }
    await pushService.sendCommentNotification(userId, {
      taskId: task.id,
      commentId: comment.id,
      task: { title: task.title, identifier: task.identifier },
      commenterName: (await actorNameOn(commenter, (task.lists ?? []).map(list => list.id))) ?? commenterName,
      content: comment.content,
      kind: kindByUser.get(userId) ?? kind,
    })
  }
  const recipientIds = Array.from(mentionedUserIds).filter(id => id !== commenter.id)
  let mentionedUsers: Array<{ id: string; isAIAgent: boolean; email: string | null }> = []
  let batchLookupFailed = false
  try {
    mentionedUsers = recipientIds.length > 0
      ? await prisma.user.findMany({
        where: { id: { in: recipientIds } },
        select: { id: true, isAIAgent: true, email: true },
      })
      : []
  } catch (err) {
    batchLookupFailed = true
    log.error({ err }, '[comments] Batched mention lookup failed; using isolated lookups')
  }
  const mentionedUsersById = new Map(mentionedUsers.map(user => [user.id, user]))

  for (const mentionedUserId of mentionedUserIds) {
    if (mentionedUserId === commenter.id) continue

    try {
      const mentionedUser = batchLookupFailed
        ? await prisma.user.findUnique({
            where: { id: mentionedUserId },
            select: { id: true, isAIAgent: true, email: true },
          })
        : mentionedUsersById.get(mentionedUserId)
      if (!mentionedUser) continue

      if (mentionedUser.isAIAgent) {
        // An agent's comment never wakes an agent: agent replies go through the
        // comment service, so without this the assistant's own answers would
        // trigger it again.
        if (commenter.isAIAgent) continue
        const { ASTRID_EMAIL } = await import('@/lib/astrid-agent')
        // The assistant's reply is a server-side model call: on a bound board
        // it is not the enrolled runtime and has no business payer (AWTD-1669).
        const bindingHold = mentionedUser.email === ASTRID_EMAIL
          ? await boundDispatchHold({
              taskId: task.id,
              agentEmail: mentionedUser.email,
              operation: 'mention-reply',
              actorUserId: commenter.id,
            })
          : null
        if (bindingHold) {
          log.info({ taskId: task.id }, `[comments] not enqueueing the assistant reply: ${bindingHold}`)
        } else if (mentionedUser.email === ASTRID_EMAIL) {
          // A durable job (AWTD-1460): the reply is a model call that outlives
          // this request, so it runs after the response and is retried if the
          // function is frozen first. One reply per comment, however many
          // times this comment's side effects run.
          const { enqueueJob } = await import('@/lib/jobs/queue')
          await enqueueJob(
            'astrid-comment-reply',
            {
              commentContent: comment.content,
              userId: commenter.id,
              userName: commenterName,
              taskId: task.id,
              taskTitle: task.title,
              listId: task.lists?.[0]?.id || null,
            },
            { dedupeKey: `astrid-comment-reply:${comment.id}` },
          )
        }
      } else {
        await pushComment(mentionedUserId, 'mentioned')
      }
    } catch (err) {
      log.error({ err: err }, `[comments] mention handling failed for user ${mentionedUserId}:`)
    }
  }

  async function persistInAppCommentNotifications(
    comment: CommentInfo,
    task: TaskInfo,
    commenter: CommenterInfo,
    mentionedUserIds: Set<string>
  ): Promise<Map<string, NotificationKind>> {
    try {
      // One query serves the two audiences fanOutComment supports but this
      // caller historically never supplied (task 9535a5a9): everyone who has
      // commented on the task, and — when this comment is a threaded reply —
      // the author of the comment being replied to, who gets the more
      // specific 'replied' kind.
      const taskComments = await prisma.comment.findMany({
        where: { taskId: task.id },
        select: { id: true, authorId: true, parentCommentId: true },
      })
      const byId = new Map(taskComments.map(c => [c.id, c]))
      const parentCommentId = byId.get(comment.id)?.parentCommentId ?? null
      const parentAuthorId = parentCommentId
        ? (byId.get(parentCommentId)?.authorId ?? null)
        : null
      const commenterIds = Array.from(
        new Set(
          taskComments
            .map(c => c.authorId)
            .filter((id): id is string => Boolean(id))
        )
      )

      const targets = fanOutComment({
        actorId: commenter.id,
        audience: {
          assigneeId: task.assigneeId,
          creatorId: task.creatorId,
          commenterIds,
          mentionedUserIds: Array.from(mentionedUserIds),
        },
        parentAuthorId,
      })
      await persistNotifications({
        targets,
        context: {
          taskId: task.id,
          commentId: comment.id,
          actorId: commenter.id,
        },
      })
      return new Map(targets.map(target => [target.userId, target.kind]))
    } catch (err) {
      log.error({ err: err }, '[comments] failed to persist in-app notifications:')
      return new Map()
    }
  }

  // Push to assignee if not already mentioned and not the commenter
  if (
    task.assigneeId &&
    task.assigneeId !== commenter.id &&
    !mentionedUserIds.has(task.assigneeId) &&
    !task.assignee?.isAIAgent
  ) {
    try {
      await pushComment(task.assigneeId, 'commented')
    } catch (err) {
      log.error({ err: err }, '[comments] assignee push notification failed:')
    }
  }

  // And to whoever this replies to (ADEV-1701). The push quotes the reply, so not once they have left the task.
  for (const [userId, kind] of kindByUser) {
    if (kind !== 'replied' || userId === task.assigneeId) continue
    try {
      if (!(await wantsPush(userId, kind))) continue
      const { requireTaskReadAccess } = await import('@/lib/api-auth-middleware')
      const mayRead = await requireTaskReadAccess(userId, task.id).then(() => true, () => false)
      if (mayRead) await pushComment(userId, kind)
    } catch (err) {
      log.error({ err }, '[comments] reply push notification failed:')
    }
  }
}

async function detectWorkflowAction(
  comment: CommentInfo,
  taskId: string,
  commenter: CommenterInfo
): Promise<void> {
  // Skip workflow command processing for AI-agent comments to prevent loops.
  if (commenter.isAIAgent) return
  if (!comment.content?.trim()) return

  try {
    const { processCommentForWorkflowAction } = await import('@/lib/comment-approval-detector')
    await processCommentForWorkflowAction(taskId, comment.id, comment.content, commenter.id)
  } catch (err) {
    log.error({ err: err }, '[comments] workflow action detection failed:')
  }
}

async function notifyAssigneeAgent(
  comment: CommentInfo,
  task: TaskInfo,
  commenter: CommenterInfo,
  isSystemGenerated: boolean
): Promise<void> {
  // Wake up the AI agent assigned to this task. Skip when:
  //  - no assignee, or assignee is not an AI agent
  //  - the commenter IS an AI agent (prevent self-loop)
  //  - the comment is system-generated (prevent automation loops)
  if (!task.assigneeId || !task.assignee?.isAIAgent) return
  if (commenter.isAIAgent) return
  if (isSystemGenerated) return

  try {
    const isCodingAgent =
      task.assignee.aiAgentType === 'coding_agent' ||
      task.assignee.email?.includes('claude@') ||
      task.assignee.name?.includes('Claude')

    if (isCodingAgent) {
      await resumeCodingAgentWorkflow(comment, task, commenter)
    } else {
      const { aiAgentWebhookService } = await import('@/lib/ai-agent-webhook-service')
      await aiAgentWebhookService.notifyCommentOnAssignedTask(
        task.id,
        comment.id,
        comment.content,
        commenter.name || commenter.email || 'Someone'
      )
    }
  } catch (err) {
    log.error({ err: err }, '[comments] notifying assignee agent failed:')
  }
}

async function resumeCodingAgentWorkflow(
  comment: CommentInfo,
  task: TaskInfo,
  commenter: CommenterInfo
): Promise<void> {
  const listWithRepo = task.lists?.find(l => l.githubRepositoryId)
  if (!listWithRepo?.githubRepositoryId) return

  // A bound board never resumes on anyone's personal settings (AWTD-1669).
  // Pilot off: null, with no reads.
  const bindingHold = await boundDispatchHold({
    taskId: task.id,
    agentEmail: task.assignee?.email,
    operation: 'workflow-resume',
    actorUserId: commenter.id,
  })
  if (bindingHold) {
    log.info({ taskId: task.id }, `[comments] not resuming the coding workflow: ${bindingHold}`)
    return
  }

  const configuredByUserId =
    resolveAgentRunOwnerId({
      aiAgentConfiguredBy: listWithRepo.aiAgentConfiguredBy,
      creatorId: task.creatorId,
    }) || commenter.id

  // In polling mode the harness that owns this agent will see the comment on its
  // own loop. Starting a workflow here would run the same task twice — once on
  // the owner's metered key, once on the subscription they chose instead.
  if (await isPollingOnlyAgent(task.assignee?.email, configuredByUserId)) {
    log.info('[comments] assignee runs in polling mode — leaving the comment for its harness')
    return
  }

  const { AIOrchestrator } = await import('@/lib/ai-orchestrator')

  let workflow = await prisma.codingTaskWorkflow.findUnique({
    where: { taskId: task.id },
  })

  // If a workflow already produced a PR or progressed past planning, let
  // processCommentForWorkflowAction handle change requests instead of restarting.
  const workflowAlreadyProcessed =
    workflow &&
    (workflow.pullRequestNumber !== null ||
      workflow.status === 'TESTING' ||
      workflow.status === 'COMPLETED' ||
      workflow.status === 'READY_TO_MERGE')

  if (workflowAlreadyProcessed) return

  if (!workflow) {
    const aiService = task.assignee?.email ? getAgentService(task.assignee.email) : 'claude'

    // OpenClaw tasks use the channel plugin (SSE), not orchestrator workflow.
    if (aiService === 'openclaw') return

    workflow = await prisma.codingTaskWorkflow.create({
      data: {
        taskId: task.id,
        status: 'PENDING',
        aiService,
        repositoryId: listWithRepo.githubRepositoryId,
        metadata: {
          triggeredBy: 'user_comment',
          userComment: comment.content,
          timestamp: new Date().toISOString(),
        },
      },
    })
  }

  const orchestrator = await AIOrchestrator.createForTask(task.id, configuredByUserId)
  const workflowId = workflow.id
  orchestrator
    .executeCompleteWorkflow(workflowId, task.id)
    .catch(async err => {
      log.error({ err: err }, '[comments] AIOrchestrator workflow failed:')
      try {
        await prisma.codingTaskWorkflow.update({
          where: { id: workflowId },
          data: {
            status: 'FAILED',
            metadata: {
              error: err instanceof Error ? err.message : String(err),
              failedAt: new Date().toISOString(),
            },
          },
        })
      } catch (e) {
        log.error({ err: e }, '[comments] Failed to update workflow status to FAILED:')
      }
    })
}
