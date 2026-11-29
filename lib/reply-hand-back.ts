/**
 * "Hand back": the quick way to return a task to whoever asked you something on it (ADEV-360).
 *
 * Jon: "we want a button on all platform. Kind of like 'send & Archive' with Gmail." Answering a
 * question in a task's comments left the task assigned to him, so the agent (or person) who asked
 * never got it back without a trip to the assignee picker. This module says when the comment
 * composer offers the one-tap way back, and to whom; the composer only draws it.
 *
 * The target rule lives in astrid-core (ADEV-399, `astrid_rules::reply_hand_back`, kind
 * `replyHandBack`) and astrid-ios asks it too; web asks the browser door (ADEV-408) and keeps no
 * copy. Its fixture is packages/astrid-rules/fixtures/hand-back.json. In short:
 *
 * - Offered only on an open task assigned to YOU.
 * - The asker is the author of the newest comment written by someone else; an
 *   `AGENT-HANDBACK: <mailbox>` line counts as written by agent `ai-agent-<mailbox>`.
 * - An agent goes back in **Ready**; a person keeps the column.
 * - The assignment counts too (ADEV-393): when someone else gave you the task (`assignedBy`) and
 *   that is at least as new as the asker's comment, the task goes back to them.
 */

import type { Comment, Task, User } from '@/types/task'
import { browserCoreRules } from '@/lib/core-rules/browser'

/** Who the task goes back to, and the board state the hand-back writes (null = unchanged). */
export interface HandBackTarget {
  userId: string
  name: string
  isAgent: boolean
  statusRole: string | null
}

type HandBackTask = Pick<Task, 'assigneeId' | 'completed' | 'comments'> &
  Partial<Pick<Task, 'assignedBy' | 'assignedAt'>>

function allComments(comments: Comment[] | undefined): Comment[] {
  return (comments ?? []).flatMap(comment => [comment, ...allComments(comment.replies)])
}

function iso(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const time = new Date(value).getTime()
  return Number.isNaN(time) ? null : new Date(time).toISOString()
}

/**
 * Whom the button hands the task back to, asked of astrid-core's `replyHandBack` rule. Null until
 * the browser door has loaded (the app shell holds its skeleton until then), when the build
 * predates the rule, and when core cannot answer: no button beats one that points at the wrong
 * person.
 */
export function handBackTarget(task: HandBackTask, currentUserId: string | null | undefined): HandBackTarget | null {
  if (!currentUserId) return null
  const door = browserCoreRules()
  if (!door?.answers('replyHandBack')) return null
  const by = task.assignedBy
  const request = {
    kind: 'replyHandBack',
    assigneeId: task.assigneeId ?? null,
    currentUserId,
    completed: task.completed === true,
    comments: allComments(task.comments).map(comment => ({
      authorId: comment.authorId ?? null,
      authorName: comment.author?.name || comment.author?.email || null,
      authorIsAgent: comment.author?.isAIAgent === true,
      content: comment.content ?? '',
      createdAt: iso(comment.createdAt),
    })),
    assignedBy: by?.id ? { id: by.id, name: by.name ?? null, isAIAgent: by.isAIAgent === true } : null,
    assignedAt: iso(task.assignedAt),
  }
  try {
    const reply = JSON.parse(door.runJson(JSON.stringify(request))) as { ok?: boolean; value?: HandBackTarget | null }
    return reply.ok === true && reply.value ? reply.value : null
  } catch {
    return null
  }
}

/**
 * The words on the one blue button: what a tap does, given whether something is typed. A person
 * keeps the column, so their button never says Ready.
 */
export function handBackTitleKey(target: HandBackTarget, hasReply: boolean): string {
  const base = 'tasks.commentsSection.handBack.'
  if (target.isAgent) return base + (hasReply ? 'replyReassignReady' : 'reassignReady')
  return base + (hasReply ? 'replyReassign' : 'reassign')
}

/**
 * The task, reassigned to `target`, for the task detail's own `onUpdate` — the path the assignee
 * picker uses. The PUT body reads `assignee`, not `assigneeId`, so both are set. `posted` are
 * comments that went out after `task` was read, so the optimistic write does not drop them.
 */
export function handedBackTask(task: Task, target: HandBackTarget, posted: Comment[] = []): Task {
  const known = allComments(task.comments).find(comment => comment.authorId === target.userId)?.author
  const assigner = task.assignedBy?.id === target.userId ? task.assignedBy : null
  const assignee: User = known ?? {
    id: target.userId,
    name: target.name,
    email: '',
    image: assigner?.image ?? undefined,
    createdAt: new Date(),
    isAIAgent: target.isAgent,
  }
  return {
    ...task,
    comments: posted.length ? [...(task.comments ?? []), ...posted] : task.comments,
    assigneeId: target.userId,
    assignee,
    ...(target.statusRole ? { statusRole: target.statusRole } : {}),
  }
}

/**
 * One tap: the reply first, then the hand-back, so whoever gets the task finds the answer already
 * there. `reply` is null when nothing is typed (a plain hand-back) and resolves false when it did
 * not go out — then the task stays with you. Resolves whether the hand-back was made.
 */
export async function replyThenHandBack(
  target: HandBackTarget,
  reply: (() => Promise<boolean>) | null,
  handBack: (target: HandBackTarget) => Promise<void>,
): Promise<boolean> {
  if (reply && !(await reply())) return false
  await handBack(target)
  return true
}
