/**
 * "Claude is working" in a task's comments, for an agent that runs somewhere
 * else: someone's own computer, usually (ADEV-1311).
 *
 * When Astrid answers from the server it sends the typing events itself
 * (lib/astrid-agent-runtime.ts). An agent on a computer only claims the task and
 * renews the claim, so those calls send them while a person's comment waits for
 * it. Apps hide the indicator 45 seconds after the last start, so the claim
 * answers ask for a renewal every COMMENT_RENEW_SECONDS until it is answered.
 *
 * Nothing here throws: an indicator is never worth failing the call it rides on.
 */
import { startTyping, stopTyping, spokenAgentName } from '@/lib/astrid-agent/typing-indicator'
import { isClaimOriginComment } from '@/lib/agent-claim-origin'
import { mentionedUserIds } from '@/lib/chat-mentions'
import { commentAudience } from '@/lib/comment-permissions'
import { REDO_CLAIM_MARKER } from '@/lib/fixall-claim'
import { LIST_PEOPLE_SELECT } from '@/lib/list-people'
import { createLogger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { DOING_STATUS_ROLE } from '@/lib/task-status'

const log = createLogger('agent-comment-working')

/** How often the computer is asked to renew while a comment waits. Under the apps' 45 seconds. */
export const COMMENT_RENEW_SECONDS = 20
const RECENT_COMMENTS = 30

/** What `astrid-agent run` writes when the harness failed (packages/astrid-sdk/src/run.ts). */
const FAILED_RUN_PREFIX = 'Agent run failed:'

interface ThreadComment {
  authorId: string | null
  content: string
  author?: { isAIAgent?: boolean | null } | null
}

/** Is a person's comment still waiting for this agent? `comments` are newest first. */
export function personAwaitsAgent(comments: readonly ThreadComment[], agentId: string): boolean {
  for (const { authorId, content, author } of comments) {
    if (!authorId) continue
    if (authorId === agentId) {
      const answers = !isClaimOriginComment(content) &&
        !content.startsWith(REDO_CLAIM_MARKER) && !content.startsWith(FAILED_RUN_PREFIX)
      if (answers) return false
      continue
    }
    if (author?.isAIAgent) continue
    const mentioned = mentionedUserIds(content)
    if (mentioned.length === 0 || mentioned.includes(agentId)) return true
  }
  return false
}

const AUDIENCE_SELECT = {
  creatorId: true,
  assigneeId: true,
  lists: { select: LIST_PEOPLE_SELECT },
} as const

const recipientsOf = (task: Parameters<typeof commentAudience>[0], agentId: string) =>
  [...commentAudience(task, { id: agentId, isAIAgent: true })]

/**
 * The agent claimed the task or renewed its claim. Shows it working if a
 * person's comment waits for it, and says whether one does.
 */
export async function showWorkingOnComment(taskId: string, agentId: string): Promise<boolean> {
  try {
    const comments = await prisma.comment.findMany({
      where: { taskId, authorId: { not: null } },
      orderBy: { createdAt: 'desc' },
      take: RECENT_COMMENTS,
      select: { authorId: true, content: true, author: { select: { isAIAgent: true } } },
    })
    if (!personAwaitsAgent(comments, agentId)) return false
    const [task, agent] = await Promise.all([
      prisma.task.findUnique({ where: { id: taskId }, select: AUDIENCE_SELECT }),
      prisma.user.findUnique({ where: { id: agentId }, select: { name: true } }),
    ])
    if (!task) return false
    startTyping({
      recipients: recipientsOf(task, agentId),
      agentId,
      agentName: spokenAgentName(agent?.name) ?? undefined,
      scope: { scope: 'task', scopeId: taskId },
    })
    return true
  } catch (err) {
    log.warn({ err, taskId }, 'Could not show an agent working on a comment')
    return false
  }
}

/** The agent answered, or no longer has the task. */
export async function stopWorkingOnComment(taskId: string, agentId: string): Promise<void> {
  try {
    const task = await prisma.task.findUnique({ where: { id: taskId }, select: AUDIENCE_SELECT })
    if (!task) return
    stopTyping({ recipients: recipientsOf(task, agentId), agentId, scope: { scope: 'task', scopeId: taskId } })
  } catch (err) {
    log.warn({ err, taskId }, 'Could not stop showing an agent working on a comment')
  }
}

interface ClaimedTaskState {
  id: string
  statusRole?: string | null
  completed?: boolean | null
  assigneeId?: string | null
  claimHolderId?: string | null
}

/** An edit that takes a claimed task away from its agent (done, moved, reassigned) ends the indicator. */
export async function stopWorkingAfterTaskWrite(before: ClaimedTaskState, after: ClaimedTaskState): Promise<void> {
  const holder = before.claimHolderId
  if (!holder || before.completed || before.statusRole !== DOING_STATUS_ROLE) return
  if (!after.completed && after.statusRole === DOING_STATUS_ROLE && after.assigneeId === holder) return
  await stopWorkingOnComment(before.id, holder)
}
